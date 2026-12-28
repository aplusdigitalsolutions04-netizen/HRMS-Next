import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { getEwMultiplier, getElPayoutInterval, elEncashmentForMonth, parseExtraComponents } from './payroll-calc';
import { getHolidayDates } from './holidays';
import { employeeCodes, inList, attendanceWeights } from './status-master';
import { applyStructureHistory } from './salary-history';
import { loadStatutoryRules, computeStatutory } from './statutory';
import { getLeaveCodes } from './leave-codes';
import { getClRules, getClQuotas, withQuota } from './leave-attendance';
import { getLeaveYearStart, fyOf, idxOf, fyMonths, fyStartDate, startIndexOf, getOpening, getOpeningElUpTo } from './leave-year';

const n = (v: any) => Number(v) || 0;
const r2 = (v: number) => Math.round(v * 100) / 100;
const pad = (v: number) => String(v).padStart(2, '0');

// ---------------------------------------------------------------------------
// Monthly salary sheet. One calculation shared by the Salary Sheet page, its
// Excel export and payslip generation, so all three always show the same numbers.
//
//   Month Days     actual days in the month (or a fixed 30, see Payslip Settings)
//   UnPaid Days    Month Days - Paid Days: absent (A) days, 0.5 for every half day (HD) and, in the running
//                  month, the days that have not come yet
//                  - weekly offs, WFH, Extra Work and holidays are always paid
//                  - a day that is in the Holiday Calendar (Settings) is paid even
//                    if attendance says absent
//   Paid Days      Month Days - UnPaid Days
//   Salary         Basic + HRA + Conveyance + Food Vouchers (from the structure)
//   PerDaySalary   Salary / Month Days
//   Net Payable    PerDaySalary x Paid Days (each component is prorated the same way)
//   EL Pay         PerDaySalary x EL days typed by HR for the month
//   Final Transfer Net Payable - Insurance - Other Deductions
//                  + Variable Pay + Incentive + EL Pay + Extra Work pay
//
// HR fixes a single day by editing it in Daily Attendance (e.g. mark it HOL or
// WFH); an approved WFH request marks its days WFH by itself.
// ---------------------------------------------------------------------------

let adjustmentsReady = false;
export async function ensureAdjustmentsTable() {
  if (adjustmentsReady) return;
  await execute(`CREATE TABLE IF NOT EXISTS salary_adjustments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    emp_code VARCHAR(50) NOT NULL,
    month INT NOT NULL,
    year INT NOT NULL,
    incentive FLOAT NULL,
    el_days FLOAT NULL,
    variable_pay FLOAT NULL,
    ew_days FLOAT NULL,
    insurance FLOAT NULL,
    other_deductions FLOAT NULL,
    statutory FLOAT NULL,
    el_show FLOAT NULL,
    updated_by VARCHAR(100) NULL,
    updated_at DATETIME NULL,
    UNIQUE KEY uq_adj (emp_code, month, year)
  )`);
  // Tables created by an earlier version get the newer columns added once.
  const cols = await query<RowDataPacket[]>(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'salary_adjustments'"
  );
  const have = new Set(cols.map(c => c.COLUMN_NAME));
  if (!have.has('variable_pay')) await execute('ALTER TABLE salary_adjustments ADD COLUMN variable_pay FLOAT NULL');
  if (!have.has('ew_days')) await execute('ALTER TABLE salary_adjustments ADD COLUMN ew_days FLOAT NULL');
  // typed on the sheet for one month: Insurance, Other Deductions and the Statutory Deductions total
  if (!have.has('insurance')) await execute('ALTER TABLE salary_adjustments ADD COLUMN insurance FLOAT NULL');
  if (!have.has('other_deductions')) await execute('ALTER TABLE salary_adjustments ADD COLUMN other_deductions FLOAT NULL');
  if (!have.has('statutory')) await execute('ALTER TABLE salary_adjustments ADD COLUMN statutory FLOAT NULL');
  if (!have.has('el_show')) await execute('ALTER TABLE salary_adjustments ADD COLUMN el_show FLOAT NULL');   // EL days HR puts on this month's payslip
  // which values the Admin changed on the sheet: { field: { was, at } }, shown highlighted to HR
  if (!have.has('admin_changes')) await execute('ALTER TABLE salary_adjustments ADD COLUMN admin_changes TEXT NULL');
  adjustmentsReady = true;
}

export function parseAdminChanges(v: any): Record<string, { was: number | null; at: string }> {
  try { const o = typeof v === 'string' ? JSON.parse(v) : v; return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

export async function getMonthDaysMode(): Promise<'actual' | '30'> {
  const rows = await query<RowDataPacket[]>("SELECT setting_value FROM system_settings WHERE setting_key = 'salary_month_days_mode'");
  return rows[0]?.setting_value === '30' ? '30' : 'actual';
}

export interface SalarySheetRow {
  emp_code: string;
  full_name: string;
  designation: string;
  month_days: number;
  till_date_days: number;    // days of the month counted so far: all of them for a month that is over, up to today for the running month
  paid_days: number;
  unpaid_days: number;
  has_attendance: boolean;
  salary: number;            // full monthly salary from the structure
  per_day_salary: number;
  net_payable: number;       // prorated salary (= sum of the four components below)
  basic_pay: number;
  hra: number;
  conveyance_allowance: number;
  food_vouchers: number;
  extra_components: { key: string; label: string; amount: number; type: 'earning' | 'deduction' | 'adjustment' }[]; // custom split columns (earnings prorated; deductions and other additions as saved)
  custom_deductions: number;
  insurance: number;
  insurance_overridden: boolean;          // typed on the sheet for this month (the salary structure value is not used)
  other_deductions: number;
  other_deductions_overridden: boolean;
  statutory: { code: string; name: string; employee: number; employer: number }[];   // PF / ESI / TDS ... as set up in Statutory Deductions
  statutory_total: number;
  statutory_overridden: boolean;
  employer_contrib: number;  // what the company pays on top (not taken from the employee)
  incentive: number;
  incentive_overridden: boolean;
  admin_changes: Record<string, { was: number | null; at: string }>;
  variable_pay: number;      // typed by HR for the month
  el_days: number | null;    // HR-entered EL days for this month, if any
  el_pay: number;
  extra_work_days: number;
  extra_work_days_overridden: boolean;
  extra_work_pay: number;
  el_earned: number;         // EL days earned this month (= Extra Work days)
  el_credited: number;       // EL days shown as given on this month's payslip: what HR typed, else by the employee's EL period
  el_credited_overridden: boolean;
  el_balance: number;        // all EL earned up to this month (only shown, never used up)
  cl_month: number;          // Casual Leave days taken this month (a half Casual Leave is half)
  upl_month: number;         // Unpaid Leave days taken this month
  cl_used: number;           // Casual Leave days taken this year up to this month (status CL = 1 day, CL/2 = half a day)
  cl_left: number;           // the Casual Leave that can still be taken, by the rules of Masters > Leave Allocation (not the whole year's quota)
  total_deductions: number;
  total_adjustments: number;
  final_salary: number;
}

export async function computeSalarySheet(month: number, year: number, onlyEmpCode?: string): Promise<SalarySheetRow[]> {
  await ensureAdjustmentsTable();
  const [mode, ewMultiplier, elInterval] = await Promise.all([getMonthDaysMode(), getEwMultiplier(), getElPayoutInterval()]);
  const statRules = await loadStatutoryRules();

  // Which employee statuses are paid on the salary sheet: Settings > Status Master (Working employee).
  const working = inList(await employeeCodes('is_working'));
  const weights = await attendanceWeights();
  const employees = await query<RowDataPacket[]>(
    `SELECT e.emp_code, e.full_name, e.designation, DATE_FORMAT(e.date_of_joining, '%Y-%m-%d') AS joined,
            ss.basic_pay, ss.hra, ss.conveyance_allowance, ss.food_vouchers,
            ss.medical_insurance, ss.other_deductions, ss.incentives, ss.el_encashment, ss.extra_components, ss.statutory_off, ef.months AS el_months
     FROM employees e JOIN salary_structures ss ON e.emp_code = ss.emp_code
     LEFT JOIN el_frequencies ef ON ef.id = ss.el_frequency_id AND ef.is_active = 1
     WHERE e.status IN ${working.sql} AND e.is_deleted = 0 ${onlyEmpCode ? 'AND e.emp_code = ?' : ''}
     ORDER BY LOWER(TRIM(e.full_name)), e.emp_code`,
    [...working.params, ...(onlyEmpCode ? [onlyEmpCode] : [])]
  );

  await applyStructureHistory(employees, month, year);   // a month before a salary revision is worked out with the structure of that time

  const calendarDays = new Date(year, month, 0).getDate();
  const monthDays = mode === '30' ? 30 : calendarDays;
  const from = `${year}-${pad(month)}-01`;
  const to = `${year}-${pad(month)}-${pad(calendarDays)}`;

  // Government/company holidays from Settings > Holiday Calendar (not a generic calendar).
  const holidays = await getHolidayDates(from, to);

  // Per employee: how many days have a record, and which days are absent / half day.
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  const rowsAtt = await query<RowDataPacket[]>(
    `SELECT emp_code, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d, status
     FROM attendance WHERE attendance_date BETWEEN ? AND ?`,
    [from, to]
  );
  const attBy = new Map<string, { total: number; unpaid: number; ew: number }>();
  for (const a of rowsAtt) {
    const k = String(a.emp_code);
    const t = attBy.get(k) || { total: 0, unpaid: 0, ew: 0 };
    t.total++;
    const w = weights[a.status]; // from Settings > Status Master
    if (w?.extraPay) t.ew++;
    // A holiday is a paid day whatever the punch data says. A future day (TeamOffice
    // lists the whole month, with no-punch days as absent) is not unpaid yet either.
    if (w && w.unpaid > 0 && !holidays.has(a.d) && a.d <= today) t.unpaid += w.unpaid;
    attBy.set(k, t);
  }

  const adj = await query<RowDataPacket[]>('SELECT emp_code, incentive, el_days, variable_pay, ew_days, insurance, other_deductions, statutory, el_show, admin_changes FROM salary_adjustments WHERE month = ? AND year = ?', [month, year]);
  const adjByEmp = new Map(adj.map(a => [String(a.emp_code), a]));
  const has = (v: any) => v !== null && v !== undefined;

  // EL (earned leave): every Extra Work day earns one EL day. Each month's earned days are known from attendance (HR's typed
  // Extra Work days for a month win). The balance is everything earned so far. "Given" shows the days the employee's EL period hands
  // over together at its end (Monthly: every month, Quarterly: Mar/Jun/Sep/Dec, ...). Nothing takes EL away - it is only shown and saved.
  const ewCodes = Object.keys(weights).filter(c => weights[c]?.extraPay);
  const earnedBy = new Map<string, number>();
  let firstYear = year;
  if (ewCodes.length) {
    const hist = await query<RowDataPacket[]>(
      `SELECT emp_code, YEAR(attendance_date) AS y, MONTH(attendance_date) AS m, COUNT(*) AS c FROM attendance
       WHERE status IN (${ewCodes.map(() => '?').join(',')}) AND attendance_date <= ? GROUP BY emp_code, y, m`,
      [...ewCodes, to]
    );
    for (const h of hist) { earnedBy.set(`${h.emp_code}|${h.y}|${h.m}`, n(h.c)); firstYear = Math.min(firstYear, Number(h.y)); }
  }
  const typed = await query<RowDataPacket[]>('SELECT emp_code, month, year, ew_days FROM salary_adjustments WHERE ew_days IS NOT NULL');
  for (const t of typed) { earnedBy.set(`${t.emp_code}|${t.year}|${t.month}`, n(t.ew_days)); firstYear = Math.min(firstYear, Number(t.year)); }
  // Casual Leave: a fixed number of days a year (Settings > Attendance Settings, 12 unless changed). Used days are the days marked
  // CL (1) and CL/2 (half) in attendance from January to this month. Shown on the sheet; it does not change anyone's pay.
  const clQuotaRow = await query<RowDataPacket[]>("SELECT setting_value FROM system_settings WHERE setting_key = 'cl_yearly_days'");
  const clQuota = Number(clQuotaRow[0]?.setting_value) >= 0 && clQuotaRow[0]?.setting_value !== undefined && clQuotaRow[0]?.setting_value !== '' ? Number(clQuotaRow[0].setting_value) : 12;
  const clCodes = await getLeaveCodes();
  // the leave year (Masters > Leave Year & Opening Balance): Casual Leave of the year is counted from its first month, and what the people
  // already used / had before the portal was started is added
  const ys = await getLeaveYearStart();
  const fy = fyOf(year, month, ys), cur = idxOf(month, ys), fyPairs = fyMonths(fy, ys);
  const openingBy = await getOpening(fy), openingEl = await getOpeningElUpTo(fy);
  const clRows = await query<RowDataPacket[]>(
    "SELECT emp_code, status, COUNT(*) AS c FROM attendance WHERE status IN (?, ?) AND attendance_date BETWEEN ? AND ? GROUP BY emp_code, status",
    [clCodes.paid, clCodes.paidHalf, fyStartDate(fy, ys), to]
  );
  // the leave days of the month itself (printed on the payslip)
  const lvRows = await query<RowDataPacket[]>(
    "SELECT emp_code, status, COUNT(*) AS c FROM attendance WHERE status IN (?, ?, ?) AND attendance_date BETWEEN ? AND ? GROUP BY emp_code, status",
    [clCodes.paid, clCodes.paidHalf, clCodes.unpaid, from, to]
  );
  const clMonthBy = new Map<string, number>(), uplMonthBy = new Map<string, number>();
  for (const c of lvRows) {
    const k = String(c.emp_code);
    if (c.status === clCodes.paid) clMonthBy.set(k, (clMonthBy.get(k) || 0) + n(c.c));
    else if (c.status === clCodes.paidHalf) clMonthBy.set(k, (clMonthBy.get(k) || 0) + n(c.c) * 0.5);
    else if (c.status === clCodes.unpaid) uplMonthBy.set(k, (uplMonthBy.get(k) || 0) + n(c.c));
  }
  const clUsedBy = new Map<string, number>();
  for (const c of clRows) clUsedBy.set(String(c.emp_code), (clUsedBy.get(String(c.emp_code)) || 0) + n(c.c) * (c.status === clCodes.paidHalf ? 0.5 : 1));
  // Leave counted from the month of Masters > Leave Allocation > "Count leave from" (the portal started in the middle of a year): earlier months earn no EL
  const clRules = await getClRules();
  const clQuotas = await getClQuotas();
  const cfm = /^(\d{4})-(\d{2})-\d{2}$/.exec(clRules.countFrom || '');
  const startKey = cfm ? Number(cfm[1]) * 12 + Number(cfm[2]) : 0;
  const beforeStart = (y: number, m: number) => startKey > 0 && y * 12 + m < startKey;
  const earnedIn = (code: string, y: number, m: number) => (beforeStart(y, m) ? 0 : earnedBy.get(`${code}|${y}|${m}`) || 0);
  // Casual Leave used in each month of this year (to work out what is left by the rules)
  const clMonthRows = await query<RowDataPacket[]>(
    "SELECT emp_code, YEAR(attendance_date) AS y, MONTH(attendance_date) AS m, status, COUNT(*) AS c FROM attendance WHERE status IN (?, ?) AND attendance_date BETWEEN ? AND ? GROUP BY emp_code, y, m, status",
    [clCodes.paid, clCodes.paidHalf, fyStartDate(fy, ys), to]
  );
  const clByEmpMonth = new Map<string, number>();
  for (const c of clMonthRows) { const k = `${c.emp_code}|${c.y}|${c.m}`; clByEmpMonth.set(k, (clByEmpMonth.get(k) || 0) + n(c.c) * (c.status === clCodes.paidHalf ? 0.5 : 1)); }
  const clLeftOf = (code: string, joined: string): number => {
    const own = withQuota(clRules, clQuotas.get(code));
    const jm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(joined || ''));
    const joinedAt = jm ? new Date(+jm[1], +jm[2] - 1, +jm[3]) : null;
    let usedMonth = 0, usedYtd = openingBy.get(code)?.cl_used || 0;
    fyPairs.forEach(([py, pm], i) => { if (i + 1 > cur) return; const v = clByEmpMonth.get(`${code}|${py}|${pm}`) || 0; usedYtd += v; if (i + 1 === cur) usedMonth = v; });
    if (own.afterMonths > 0 && joinedAt) {
      const since = (year - joinedAt.getFullYear()) * 12 + (month - 1 - joinedAt.getMonth());
      if (since < own.afterMonths) return 0;
    }
    const start = startIndexOf(own, joinedAt, fy, ys);
    let left = own.carry ? own.monthly * Math.max(1, cur - start + 1) - usedYtd : own.monthly - usedMonth;
    if (own.yearly > 0) left = Math.min(left, own.yearly - usedYtd);
    return r2(Math.max(0, left));
  };
  const creditedIn = (code: string, y: number, m: number, period: number) => {
    if (m % period !== 0) return 0;
    let t = 0;
    for (let k = Math.max(1, m - period + 1); k <= m; k++) t += earnedIn(code, y, k);
    return t;
  };

  // The running month is paid only for the days that have come (1st to today); the days still to come are not salary yet
  const nowM = now.getFullYear() * 12 + now.getMonth() + 1, thisM = year * 12 + month;
  const elapsed = thisM === nowM ? Math.min(monthDays, now.getDate()) : monthDays;
  const sheet = employees.map((e): SalarySheetRow => {
    const a = attBy.get(String(e.emp_code));
    const hasAtt = !!a && a.total > 0;
    const unpaid = hasAtt ? a!.unpaid : 0;
    const paid = Math.max(0, Math.min(elapsed, monthDays) - unpaid);
    const factor = monthDays > 0 ? paid / monthDays : 0;

    const allExtras = parseExtraComponents(e.extra_components);
    const extras = allExtras.filter(x => x.type === 'earning');            // part of the salary
    const extraDeds = allExtras.filter(x => x.type === 'deduction');       // taken off, never prorated
    const extraAdjs = allExtras.filter(x => x.type === 'adjustment');      // added on top like an incentive, never prorated
    const customAdjustments = r2(extraAdjs.reduce((t, x) => t + x.amount, 0));
    const customDeductions = r2(extraDeds.reduce((t, x) => t + x.amount, 0));
    const salary = n(e.basic_pay) + n(e.hra) + n(e.conveyance_allowance) + n(e.food_vouchers) + extras.reduce((t, x) => t + x.amount, 0);
    const perDay = monthDays > 0 ? salary / monthDays : 0;
    const basic = r2(n(e.basic_pay) * factor);
    const hra = r2(n(e.hra) * factor);
    const conv = r2(n(e.conveyance_allowance) * factor);
    const food = r2(n(e.food_vouchers) * factor);
    const extraPaid = extras.map(x => ({ key: x.key, label: x.label, amount: r2(x.amount * factor), type: 'earning' as const }));
    const netPayable = r2(basic + hra + conv + food + extraPaid.reduce((t, x) => t + x.amount, 0));

    const o = adjByEmp.get(String(e.emp_code));
    const incentiveOverridden = !!o && has(o.incentive);
    const incentive = incentiveOverridden ? n(o!.incentive) : n(e.incentives);
    const variablePay = o && has(o.variable_pay) ? n(o.variable_pay) : 0;
    const elDays = o && has(o.el_days) ? n(o.el_days) : null;
    const elPay = elDays !== null ? r2(elDays * perDay) : n(elEncashmentForMonth(e.el_encashment, month, Number(e.el_months) >= 1 ? Number(e.el_months) : elInterval));

    const ewOverridden = !!o && has(o.ew_days);
    const ewDays = ewOverridden ? n(o!.ew_days) : hasAtt ? a!.ew : 0;
    const ewPay = r2(perDay * ewDays * ewMultiplier);

    // Insurance, Other Deductions and the Statutory Deductions total can be typed on the sheet for one month; otherwise the structure / the rules decide
    const insOverridden = !!o && has(o.insurance), otherOverridden = !!o && has(o.other_deductions), statOverridden = !!o && has(o.statutory);
    const insurance = insOverridden ? n(o!.insurance) : n(e.medical_insurance);
    const otherDed = otherOverridden ? n(o!.other_deductions) : n(e.other_deductions);
    const stat0 = computeStatutory(statRules, { basicPaid: basic, grossPaid: netPayable, fullGross: salary, off: String(e.statutory_off || '').split(',').map(x => x.trim()).filter(Boolean) });
    const stat = statOverridden ? { ...stat0, employee: n(o!.statutory), lines: [{ code: 'EDITED', name: 'Statutory deductions', employee: n(o!.statutory), employer: 0 }] } : stat0;
    const totalDed = r2(insurance + otherDed + customDeductions + stat.employee);
    const totalAdj = r2(variablePay + incentive + elPay + ewPay + customAdjustments);

    const code = String(e.emp_code);
    const period = Number(e.el_months) >= 1 ? Number(e.el_months) : elInterval;
    let elBalance = 0;
    for (let y = firstYear; y <= year; y++) for (let m = 1; m <= (y === year ? month : 12); m++) elBalance += earnedIn(code, y, m);
    elBalance += openingEl.get(code) || 0;   // Earned Leave carried in when the portal was started

    return {
      emp_code: String(e.emp_code), full_name: e.full_name || '', designation: e.designation || '',
      month_days: monthDays, till_date_days: elapsed, paid_days: paid, unpaid_days: r2(Math.max(0, monthDays - paid)), has_attendance: hasAtt,
      salary: r2(salary), per_day_salary: r2(perDay), net_payable: netPayable,
      basic_pay: basic, hra, conveyance_allowance: conv, food_vouchers: food, extra_components: [...extraPaid, ...extraDeds.map(x => ({ key: x.key, label: x.label, amount: r2(x.amount), type: 'deduction' as const })), ...extraAdjs.map(x => ({ key: x.key, label: x.label, amount: r2(x.amount), type: 'adjustment' as const }))], custom_deductions: customDeductions,
      insurance, insurance_overridden: insOverridden, other_deductions: otherDed, other_deductions_overridden: otherOverridden, statutory: stat.lines, statutory_total: stat.employee, statutory_overridden: statOverridden, employer_contrib: stat.employer,
      incentive, incentive_overridden: incentiveOverridden,
      admin_changes: parseAdminChanges(o?.admin_changes),
      variable_pay: variablePay,
      el_days: elDays, el_pay: elPay,
      extra_work_days: ewDays, extra_work_days_overridden: ewOverridden, extra_work_pay: ewPay,
      el_earned: beforeStart(year, month) ? 0 : r2(ewDays), el_credited: r2(o && has(o.el_show) ? n(o.el_show) : creditedIn(code, year, month, period)), el_credited_overridden: !!o && has(o.el_show), el_balance: r2(elBalance),
      cl_month: r2(clMonthBy.get(code) || 0), upl_month: r2(uplMonthBy.get(code) || 0),
      cl_used: r2((clUsedBy.get(code) || 0) + (openingBy.get(code)?.cl_used || 0)), cl_left: clLeftOf(code, e.joined),
      total_deductions: totalDed, total_adjustments: totalAdj,
      final_salary: r2(netPayable - totalDed + totalAdj),
    };
  });

  // Saved in the database (one row per employee and month, rewritten each time the sheet is worked out). Future months are not saved.
  const nowD = new Date();
  if (year * 12 + month <= nowD.getFullYear() * 12 + nowD.getMonth() + 1) {
    await execute(`CREATE TABLE IF NOT EXISTS el_ledger (
      id INT AUTO_INCREMENT PRIMARY KEY, emp_code VARCHAR(50) NOT NULL, month INT NOT NULL, year INT NOT NULL,
      earned_days FLOAT NOT NULL DEFAULT 0, credited_days FLOAT NOT NULL DEFAULT 0, balance_days FLOAT NOT NULL DEFAULT 0,
      period_months INT NOT NULL DEFAULT 1, updated_at DATETIME NULL, UNIQUE KEY uq_el_ledger (emp_code, month, year))`);
    for (const r of sheet) {
      const emp = employees.find(x => String(x.emp_code) === r.emp_code);
      const period = Number(emp?.el_months) >= 1 ? Number(emp?.el_months) : elInterval;
      await execute(
        `INSERT INTO el_ledger (emp_code, month, year, earned_days, credited_days, balance_days, period_months, updated_at) VALUES (?,?,?,?,?,?,?,NOW())
         ON DUPLICATE KEY UPDATE earned_days = VALUES(earned_days), credited_days = VALUES(credited_days), balance_days = VALUES(balance_days), period_months = VALUES(period_months), updated_at = NOW()`,
        [r.emp_code, month, year, r.el_earned, r.el_credited, r.el_balance, period]
      ).catch(() => {});
    }
  }
  return sheet;
}

// HR sets a month's manual entries for one employee. null clears an entry (back
// to the salary structure / attendance value).
export type AdjustmentPatch = { incentive?: number | null; el_days?: number | null; variable_pay?: number | null; ew_days?: number | null; insurance?: number | null; other_deductions?: number | null; statutory?: number | null; el_show?: number | null };
const ADJ_FIELDS = ['incentive', 'el_days', 'variable_pay', 'ew_days', 'insurance', 'other_deductions', 'statutory', 'el_show'] as const;

// `admin` is given when the Admin makes the change: the value each field showed before, so HR can see what was changed.
// A later change by HR removes the mark of that field.
export async function saveAdjustment(empCode: string, month: number, year: number, patch: AdjustmentPatch, by: string, admin?: { before: Record<string, number | null> }) {
  await ensureAdjustmentsTable();
  const existing = await query<RowDataPacket[]>('SELECT * FROM salary_adjustments WHERE emp_code = ? AND month = ? AND year = ?', [empCode, month, year]);
  const merged: Record<string, number | null> = {};
  for (const f of ADJ_FIELDS) merged[f] = f in patch ? (patch as any)[f] : existing[0]?.[f] ?? null;
  if (existing.length > 0) {
    await execute(
      'UPDATE salary_adjustments SET incentive = ?, el_days = ?, variable_pay = ?, ew_days = ?, insurance = ?, other_deductions = ?, statutory = ?, el_show = ?, updated_by = ?, updated_at = NOW() WHERE id = ?',
      [merged.incentive, merged.el_days, merged.variable_pay, merged.ew_days, merged.insurance, merged.other_deductions, merged.statutory, merged.el_show, by, existing[0].id]
    );
  } else {
    await execute(
      'INSERT INTO salary_adjustments (emp_code, month, year, incentive, el_days, variable_pay, ew_days, insurance, other_deductions, statutory, el_show, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NOW())',
      [empCode, month, year, merged.incentive, merged.el_days, merged.variable_pay, merged.ew_days, merged.insurance, merged.other_deductions, merged.statutory, merged.el_show, by]
    );
  }
  const marks = parseAdminChanges(existing[0]?.admin_changes);
  const at = new Date().toISOString();
  for (const f of Object.keys(patch)) {
    if (!admin) { delete marks[f]; continue; }
    const was = marks[f] ? marks[f].was : admin.before[f] ?? null;
    if (merged[f] !== null && was !== null && Number(merged[f]) === Number(was)) delete marks[f];   // put back as it was
    else marks[f] = { was, at };
  }
  await execute('UPDATE salary_adjustments SET admin_changes = ? WHERE emp_code = ? AND month = ? AND year = ?', [Object.keys(marks).length ? JSON.stringify(marks) : null, empCode, month, year]);
}

import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { uuidv4 } from './utils';
import { getWeeklyOffDays } from './teamoffice';
import { getHolidayDates, getNoSandwichHolidayDates } from './holidays';
import { attendanceByBehavior, attendanceCodesByBehavior } from './status-master';
import { getLeaveYearStart, fyOf, idxOf, fyMonths, startIndexOf, getOpening } from './leave-year';
import { getLeaveCodes, getLeaveAllocOrder } from './leave-codes';
import { logAttendanceChange } from './attendance-changes';

const pad = (v: number) => String(v).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const ym = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

// Casual Leave days an employee gets in one calendar month (Settings > Attendance Settings). 1 unless HR changes it.
export async function getClPerMonth(): Promise<number> {
  const r = await query<RowDataPacket[]>("SELECT setting_value FROM system_settings WHERE setting_key = 'cl_monthly_days'");
  const raw = r[0]?.setting_value;
  const v = raw === undefined || raw === null || raw === '' ? 1 : Number(raw);
  return v >= 0 ? v : 1;
}

// The Casual Leave rules (Settings > Attendance Settings), all set by HR:
//   monthly   CL days earned in a calendar month (1)            yearly      most CL days in a calendar year (12; 0 = no yearly limit)
//   carry     unused CL of the earlier months of the year can be used later (off: a month's CL is for that month only)
//   halfRule  'cl' = a half-day leave uses half a CL when there is one, else it is an unpaid Half Day; 'unpaid' = a half-day leave is always an unpaid Half Day
//   afterMonths  CL can be used only after this many months from the joining date (0 = from the first day)
//   maxPerLeave  most CL days one leave request can use; the rest of its days are Unpaid Leave (0 = no limit)
//   sandwichUsesCl  weekly offs / holidays that count as leave because of the sandwich rule may use CL (off: they are always Unpaid Leave)
export interface ClRules { monthly: number; yearly: number; carry: boolean; halfRule: 'cl' | 'unpaid'; afterMonths: number; maxPerLeave: number; sandwichUsesCl: boolean; countFrom: string }

// The year of leave starts in the month HR set (Masters > Leave Year & Opening Balance, January unless changed); the first month that earns
// leave is the joining month or the "Count leave from" month (Masters > Leave Allocation), whichever is later: see startIndexOf in leave-year.ts.
// An employee may have a Casual Leave quota of their own (Masters > Leave Allocation). Empty means the company's rule.
export type ClQuota = { monthly: number | null; yearly: number | null };
let quotaReady = false;
export async function ensureClQuotaTable() {
  if (quotaReady) return;
  await execute(`CREATE TABLE IF NOT EXISTS employee_cl_quota (
    emp_code VARCHAR(50) PRIMARY KEY, monthly FLOAT NULL, yearly FLOAT NULL, updated_by VARCHAR(255) NULL, updated_at DATETIME NULL)`);
  quotaReady = true;
}
export async function getClQuotas(): Promise<Map<string, ClQuota>> {
  await ensureClQuotaTable();
  const rows = await query<RowDataPacket[]>('SELECT emp_code, monthly, yearly FROM employee_cl_quota');
  return new Map(rows.map(r => [String(r.emp_code), { monthly: r.monthly === null ? null : Number(r.monthly), yearly: r.yearly === null ? null : Number(r.yearly) }]));
}
export const withQuota = (rules: ClRules, q?: ClQuota): ClRules => (q ? { ...rules, monthly: q.monthly ?? rules.monthly, yearly: q.yearly ?? rules.yearly } : rules);

export async function getClRules(empCode?: string): Promise<ClRules> {
  const keys = ['cl_monthly_days', 'cl_yearly_days', 'cl_carry_forward', 'cl_half_day_rule', 'cl_after_months', 'cl_max_per_leave', 'cl_sandwich_uses_cl', 'leave_count_from'];
  const r = await query<RowDataPacket[]>(`SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN (${keys.map(() => '?').join(',')})`, keys);
  const m: Record<string, string> = {}; r.forEach(x => { m[x.setting_key] = x.setting_value; });
  const num = (k: string, d: number, lo: number, hi: number) => { const v = m[k]; if (v === undefined || v === null || v === '') return d; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
  const company: ClRules = {
    monthly: num('cl_monthly_days', 1, 0, 31), yearly: num('cl_yearly_days', 12, 0, 366), carry: m.cl_carry_forward === '1',
    halfRule: m.cl_half_day_rule === 'unpaid' ? 'unpaid' : 'cl', afterMonths: Math.floor(num('cl_after_months', 0, 0, 60)), maxPerLeave: num('cl_max_per_leave', 0, 0, 366), sandwichUsesCl: m.cl_sandwich_uses_cl !== '0',
    countFrom: /^\d{4}-\d{2}-\d{2}$/.test(String(m.leave_count_from || '')) ? String(m.leave_count_from) : '',
  };
  return empCode ? withQuota(company, (await getClQuotas()).get(String(empCode))) : company;
}

// Sandwich leave (Settings > Attendance Settings): when a leave has at least this many working days (3 unless changed), the weekly offs
// and holidays that fall between its leave days count as leave too, so Thu + Fri + Mon makes Saturday and Sunday leave days as well.
export async function getSandwichSettings(): Promise<{ on: boolean; minDays: number; weekoff: boolean; holiday: boolean }> {
  const r = await query<RowDataPacket[]>("SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('sandwich_leave_on', 'sandwich_min_days', 'sandwich_weekoff', 'sandwich_holiday')");
  let on = true, minDays = 3, weekoff = true, holiday = true;
  for (const x of r) {
    if (x.setting_key === 'sandwich_leave_on') on = x.setting_value !== '0';
    if (x.setting_key === 'sandwich_weekoff') weekoff = x.setting_value !== '0';
    if (x.setting_key === 'sandwich_holiday') holiday = x.setting_value !== '0';
    if (x.setting_key === 'sandwich_min_days') { const n = Number(x.setting_value); if (n >= 1 && n <= 31) minDays = n; }
  }
  return { on, minDays, weekoff, holiday };
}

// Undo markLeaveDays when an approved leave is cancelled: the rows it wrote (manual "Leave approved" entries) in the range are removed, so
// the days go back to what the attendance sync makes of them, and the CL they used counts as unused again (CL used is counted from these rows).
export async function unmarkLeaveDays(employeeId: string, start: any, end: any): Promise<number> {
  const emps = await query<RowDataPacket[]>('SELECT emp_code FROM employees WHERE id = ?', [employeeId]);
  if (emps.length === 0 || !emps[0].emp_code) return 0;
  const from = new Date(start), to = new Date(end);
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || to < from) return 0;
  const a = ymd(new Date(from.getFullYear(), from.getMonth(), from.getDate())), b = ymd(new Date(to.getFullYear(), to.getMonth(), to.getDate()));
  const gone = await query<RowDataPacket[]>("SELECT DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d, status FROM attendance WHERE emp_code = ? AND attendance_date BETWEEN ? AND ? AND remark LIKE 'Manual entry: Leave approved%' AND in_time IS NULL", [emps[0].emp_code, a, b]);
  const r: any = await execute(
    "DELETE FROM attendance WHERE emp_code = ? AND attendance_date BETWEEN ? AND ? AND remark LIKE 'Manual entry: Leave approved%' AND in_time IS NULL",
    [emps[0].emp_code, a, b]
  );
  for (const g of gone) await logAttendanceChange(emps[0].emp_code, g.d, { status: g.status }, null, null, 'leave', 'Leave cancelled');
  return Number(r?.affectedRows ?? r?.[0]?.affectedRows ?? 0);
}

// When a leave request is fully approved, every working day in its range goes into attendance as paid or unpaid leave:
// the month's Casual Leave (1 day a month) is used first, and the days beyond it become Unpaid Leave (UPL). So 3 leave days
// in a month are 1 CL + 2 UPL. A half-day leave uses half a CL, or becomes a Half Day when the CL is already used up.
// Weekly offs, holidays, Extra Work days and days the employee actually punched in are left alone. The rows are saved as manual
// entries, so the TeamOffice sync does not turn them back into Absent.
// 00:00 / 00:00 is how an Absent day is stored, not a punch
const realPunch = (t: any) => !!t && !/^0{1,2}:0{2}(:0{2})?$/.test(String(t).trim());
export const parseSkipDates = (v: any): string[] => String(v || '').split(',').map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x));

export async function markLeaveDays(employeeId: string, start: any, end: any, duration: any, by: string, skipDates: string[] = []): Promise<{ cl: number; upl: number; half: number; skipped: number; sandwich: number }> {
  const out = { cl: 0, upl: 0, half: 0, skipped: 0, sandwich: 0 };
  const emps = await query<RowDataPacket[]>('SELECT emp_code, full_name, DATE_FORMAT(date_of_joining, \'%Y-%m-%d\') AS joined FROM employees WHERE id = ?', [employeeId]);
  if (emps.length === 0 || !emps[0].emp_code) return out;
  const { emp_code: empCode, full_name: name } = emps[0];

  const from = new Date(start), to = new Date(end);
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || to < from) return out;
  const fromD = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const toD = new Date(to.getFullYear(), to.getMonth(), to.getDate());

  const weeklyOff = await getWeeklyOffDays();
  const holidays = await getHolidayDates(ymd(fromD), ymd(toD));
  const noSandwichHolidays = await getNoSandwichHolidayDates(ymd(fromD), ymd(toD)); // holidays HR marked as not counting in sandwich leave
  const keepCodes = await attendanceCodesByBehavior('week_off', 'holiday', 'extra_work');
  const halfDayCode = (await attendanceByBehavior('half_day'))?.code || 'HD';
  const rules = await getClRules(String(empCode));
  const codes = await getLeaveCodes();   // the statuses a leave day is saved with (Masters > Leave Allocation)
  const jm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(emps[0].joined || ''));
  const joinedAt = jm ? new Date(+jm[1], +jm[2] - 1, +jm[3]) : null;
  const halfLeave = fromD.getTime() === toD.getTime() && Number(duration) > 0 && Number(duration) < 1;
  const weight = halfLeave ? 0.5 : 1;

  // CL already used in each month of a year (days of this range that are being marked again do not count twice)
  const monthUsed = new Map<string, number>();
  const loaded = new Set<number>();
  const loadYear = async (y: number) => {
    if (loaded.has(y)) return;
    loaded.add(y);
    const rows = await query<RowDataPacket[]>(
      "SELECT DATE_FORMAT(attendance_date, '%Y-%m') AS ym, status, COUNT(*) AS c FROM attendance WHERE emp_code = ? AND status IN (?, ?) AND YEAR(attendance_date) = ? AND NOT (attendance_date BETWEEN ? AND ?) GROUP BY ym, status",
      [empCode, codes.paid, codes.paidHalf, y, ymd(fromD), ymd(toD)]
    );
    rows.forEach(r => monthUsed.set(r.ym, (monthUsed.get(r.ym) || 0) + Number(r.c) * (r.status === codes.paidHalf ? 0.5 : 1)));
  };
  // CL a day can still use under HR's rules
  const yearStart = await getLeaveYearStart();
  const openingOf = new Map<number, number>();   // CL already taken before the portal, by year (Masters > Leave Year & Opening Balance)
  const clAvailable = async (d: Date): Promise<number> => {
    const y = d.getFullYear(), m = d.getMonth() + 1;
    const fy = fyOf(y, m, yearStart), cur = idxOf(m, yearStart), pairs = fyMonths(fy, yearStart);
    for (const cy of new Set(pairs.map(p => p[0]))) await loadYear(cy);
    if (!openingOf.has(fy)) openingOf.set(fy, (await getOpening(fy, empCode)).get(String(empCode))?.cl_used || 0);
    const opening = openingOf.get(fy) || 0;
    let usedMonth = 0, usedYtd = opening, usedYear = opening;
    pairs.forEach(([py, pm], k) => { const v = monthUsed.get(`${py}-${pad(pm)}`) || 0; usedYear += v; if (k + 1 <= cur) usedYtd += v; if (k + 1 === cur) usedMonth = v; });
    if (rules.afterMonths > 0 && joinedAt) {
      const since = (y - joinedAt.getFullYear()) * 12 + (m - 1 - joinedAt.getMonth()) - (d.getDate() < joinedAt.getDate() ? 1 : 0);
      if (since < rules.afterMonths) return 0;
    }
    const startMonth = startIndexOf(rules, joinedAt, fy, yearStart);
    let avail = rules.carry ? rules.monthly * Math.max(1, cur - startMonth + 1) - usedYtd : rules.monthly - usedMonth;
    if (rules.yearly > 0) avail = Math.min(avail, rules.yearly - usedYear);
    return avail;
  };
  let clWeightThisLeave = 0;

  // every day of the range, and whether it is an off day (weekly off or holiday)
  const days: { d: Date; off: boolean; sandwiched: boolean }[] = [];
  const skip = new Set(skipDates);   // days inside the range that the employee did not take leave on (for example the 2nd and the 4th, not the 3rd)
  for (let d = new Date(fromD); d <= toD; d.setDate(d.getDate() + 1)) { if (skip.has(ymd(d))) continue; days.push({ d: new Date(d), off: weeklyOff.includes(d.getDay()) || holidays.has(ymd(d)), sandwiched: false }); }

  // Sandwich: off days with a leave (working) day before and after them inside this leave, when the leave is long enough.
  const sandwich = await getSandwichSettings();
  const working = days.map((x, i) => (x.off ? -1 : i)).filter(i => i >= 0);
  if (sandwich.on && !halfLeave && skip.size === 0 && working.length >= sandwich.minDays) {
    const firstW = working[0], lastW = working[working.length - 1];
    // HR decides which kinds of off day can be sandwiched: weekly offs (Sat/Sun), holidays, or both. A holiday counts as a holiday even when it falls on a weekly off.
    for (let i = firstW; i <= lastW; i++) {
      if (!days[i].off) continue;
      const isHoliday = holidays.has(ymd(days[i].d));
      if (isHoliday ? sandwich.holiday && !noSandwichHolidays.has(ymd(days[i].d)) : sandwich.weekoff) days[i].sandwiched = true;
    }
  }

  for (const { d, off, sandwiched } of days) {
    if (off && !sandwiched) continue;
    const date = ymd(d);
    const existing = await query<RowDataPacket[]>('SELECT id, status, in_time, out_time FROM attendance WHERE emp_code = ? AND attendance_date = ?', [empCode, date]);
    // a week off / holiday row can be turned into leave only by the sandwich rule; Extra Work and punched days are always left alone
    const keep = sandwiched ? await attendanceCodesByBehavior('extra_work') : keepCodes;
    if (existing.length > 0 && (keep.includes(existing[0].status) || realPunch(existing[0].in_time))) { out.skipped++; continue; }

    let status: string, kind: 'cl' | 'upl' | 'half';
    const clAllowed = !(sandwiched && !rules.sandwichUsesCl) && !(halfLeave && rules.halfRule === 'unpaid')
      && (rules.maxPerLeave === 0 || clWeightThisLeave + weight <= rules.maxPerLeave + 1e-9);
    if (clAllowed && (await clAvailable(d)) >= weight - 1e-9) { status = halfLeave ? codes.paidHalf : codes.paid; kind = 'cl'; monthUsed.set(ym(d), (monthUsed.get(ym(d)) || 0) + weight); clWeightThisLeave += weight; }
    else if (halfLeave) { status = halfDayCode; kind = 'half'; }
    else { status = codes.unpaid; kind = 'upl'; }

    const remark = `Manual entry: Leave approved (${status}${sandwiched ? ', sandwich' : ''})`;
    if (existing.length > 0) {
      await execute('UPDATE attendance SET status=?, in_time=NULL, out_time=NULL, working_hours=0, remark=?, created_by=?, is_status=1 WHERE id=?', [status, remark, by, existing[0].id]);
    } else {
      await execute(
        'INSERT INTO attendance (id, emp_code, name, department, attendance_date, day, in_time, out_time, working_hours, status, remark, created_by, is_status) VALUES (?,?,?,?,?,?,NULL,NULL,0,?,?,?,1)',
        [uuidv4(), empCode, name, null, date, d.toLocaleDateString('en-US', { weekday: 'long' }), status, remark, by]
      );
    }
    await logAttendanceChange(empCode, date, existing[0] || null, { in_time: null, out_time: null, status }, by, 'leave', 'Leave approved');
    out[kind]++;
    if (sandwiched) out.sandwich++;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Which leave day gets the paid leave (Masters > Leave Allocation).
//   'approval'  the leave approved first takes the month's Casual Leave (the way it always was)
//   'date'      the earliest leave day of the year takes it, whenever the leave was approved: after an approval or a cancellation every approved
//               leave of that year is taken out of attendance and put back, earliest first
// HR's own entries (Manual entry other than "Leave approved"), punched days, week offs and holidays are never touched (see markLeaveDays).
// ---------------------------------------------------------------------------------------------------------------------------------
type Marked = { cl: number; upl: number; half: number; skipped: number; sandwich: number };
const NONE: Marked = { cl: 0, upl: 0, half: 0, skipped: 0, sandwich: 0 };
const yearsOf = (start: any, end: any) => { const a = new Date(start).getFullYear(), b = new Date(end).getFullYear(); const out: number[] = []; for (let y = a; y <= b; y++) out.push(y); return out; };

// every approved leave of the employee that touches the years, put back in date order; returns what the leave `onlyId` got (when given)
export async function rebalanceLeaveYears(employeeId: string, years: number[], by: string, onlyId?: any): Promise<Marked> {
  const ys = [...new Set(years)].filter(y => y > 1990 && y < 2200);
  if (!ys.length) return NONE;
  const leaves = await query<RowDataPacket[]>(
    `SELECT id, start_date, end_date, duration, skip_dates FROM leave_requests WHERE employee_id = ? AND status = 'Approved' AND YEAR(start_date) <= ? AND YEAR(end_date) >= ? ORDER BY start_date, id`,
    [employeeId, Math.max(...ys), Math.min(...ys)]);
  for (const l of leaves) await unmarkLeaveDays(employeeId, l.start_date, l.end_date);
  let mine: Marked = NONE;
  for (const l of leaves) {
    const m = await markLeaveDays(employeeId, l.start_date, l.end_date, l.duration, by, parseSkipDates(l.skip_dates));
    if (onlyId !== undefined && String(l.id) === String(onlyId)) mine = m;
  }
  return mine;
}

// a leave was fully approved: its days go into attendance
export async function applyApprovedLeave(employeeId: string, leaveId: any, start: any, end: any, duration: any, by: string): Promise<Marked> {
  if ((await getLeaveAllocOrder()) === 'approval') {
    const sk = (await query<RowDataPacket[]>('SELECT skip_dates FROM leave_requests WHERE id = ?', [leaveId]))[0]?.skip_dates;
    return markLeaveDays(employeeId, start, end, duration, by, parseSkipDates(sk));
  }
  return rebalanceLeaveYears(employeeId, yearsOf(start, end), by, leaveId);
}

// an approved leave was cancelled: its days go back, and the paid leave it held can go to another leave
export async function applyCancelledLeave(employeeId: string, start: any, end: any, by: string): Promise<number> {
  const removed = await unmarkLeaveDays(employeeId, start, end);
  if ((await getLeaveAllocOrder()) === 'date') await rebalanceLeaveYears(employeeId, yearsOf(start, end), by);
  return removed;
}

// all the leave saved so far, for everybody, in date order (the "Apply to what is already saved" button): how many days changed
export async function rebalanceAllLeaves(by: string, onlyYear?: number): Promise<{ employees: number; days_changed: number; days_total: number }> {
  await ensureLeaveAllocationLog();
  const codes = await getLeaveCodes();
  const people = await query<RowDataPacket[]>(
    `SELECT DISTINCT employee_id, YEAR(start_date) AS y1, YEAR(end_date) AS y2 FROM leave_requests WHERE status = 'Approved' ${onlyYear ? 'AND YEAR(start_date) <= ? AND YEAR(end_date) >= ?' : ''}`,
    onlyYear ? [onlyYear, onlyYear] : []);
  const byEmp = new Map<string, Set<number>>();
  for (const p of people) { const set = byEmp.get(String(p.employee_id)) || new Set<number>(); for (let y = Number(p.y1); y <= Number(p.y2); y++) set.add(y); byEmp.set(String(p.employee_id), set); }
  let changed = 0, total = 0;
  for (const [empId, ys] of byEmp) {
    const emp = (await query<RowDataPacket[]>('SELECT emp_code FROM employees WHERE id = ?', [empId]))[0];
    if (!emp) continue;
    const snap = async () => {
      const rows = await query<RowDataPacket[]>(
        "SELECT DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d, status FROM attendance WHERE emp_code = ? AND remark LIKE 'Manual entry: Leave approved%' AND status IN (?, ?, ?)",
        [emp.emp_code, codes.paid, codes.paidHalf, codes.unpaid]);
      return new Map<string, string>(rows.map(r => [r.d, r.status]));
    };
    const before = await snap();
    await rebalanceLeaveYears(empId, [...ys], by);
    const after = await snap();
    total += after.size;
    for (const [d, st] of after) {
      if (before.get(d) === st) continue;
      changed++;
      await execute('INSERT INTO leave_allocation_log (emp_code, attendance_date, old_status, new_status, changed_by) VALUES (?,?,?,?,?)', [emp.emp_code, d, before.get(d) || null, st, by]).catch(() => {});
    }
  }
  return { employees: byEmp.size, days_changed: changed, days_total: total };
}

// the days changed by "Apply to the leave already saved" (what they were and what they became)
export async function ensureLeaveAllocationLog() {
  await execute(`CREATE TABLE IF NOT EXISTS leave_allocation_log (
    id INT AUTO_INCREMENT PRIMARY KEY, emp_code VARCHAR(50) NOT NULL, attendance_date DATE NOT NULL, old_status VARCHAR(20) NULL, new_status VARCHAR(20) NULL,
    changed_by VARCHAR(190) NULL, changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY ix_lal_emp (emp_code, attendance_date)
  )`);
}

// Once, the first time the server runs with the date order: the leave that was already saved is put in date order too, so the days already in
// attendance are right without anybody pressing a button. The flag is set first, so two server processes never do it twice.
export async function runLeaveAllocationOnce() {
  const FLAG = 'leave_alloc_migrated_v1';
  try {
    await ensureLeaveAllocationLog();
    const done = await query<RowDataPacket[]>('SELECT id FROM system_settings WHERE setting_key = ?', [FLAG]);
    if (done.length > 0) return;
    await execute('INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES (?, ?, NOW())', [FLAG, 'started']);
    if ((await getLeaveAllocOrder()) !== 'date') { await execute("UPDATE system_settings SET setting_value = 'skipped (approval order)' WHERE setting_key = ?", [FLAG]); return; }
    const r = await rebalanceAllLeaves('system');
    await execute('UPDATE system_settings SET setting_value = ? WHERE setting_key = ?', [`done: ${r.days_changed} of ${r.days_total} leave days changed for ${r.employees} employees`, FLAG]);
    console.log(`[leave-allocation] the saved leave was put in date order: ${r.days_changed} of ${r.days_total} days changed (${r.employees} employees)`);
  } catch (e: any) { console.error('[leave-allocation] could not put the saved leave in order:', e?.message || e); }
}

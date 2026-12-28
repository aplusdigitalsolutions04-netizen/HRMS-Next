// @ts-nocheck
import { query, execute, withNamedLock } from './db';
import { uuidv4 } from './utils';
import { RowDataPacket } from 'mysql2';
import { ensurePayslipColumns } from './payroll-calc';
import { computeSalarySheet } from './salary-sheet';

// New payslips start as DRAFT: HR checks them, then approves (and emails). Employees only ever see
// APPROVED ones. Numbers always come from the Salary Sheet calculation, so a draft equals what the
// sheet showed when it was made.

const n0 = (v: any) => Number(v) || 0;
const r2n = (v: number) => Math.round(v * 100) / 100;

export async function insertPayslipRow(r: any, month: number, year: number, generatedBy: string, status: 'DRAFT' | 'APPROVED' = 'DRAFT'): Promise<string> {
  const id = uuidv4();
  await execute(
    `INSERT INTO payslips (id, emp_code, month, year, basic_pay, hra, conveyance_allowance, food_vouchers, medical_insurance, other_deductions, incentives, el_encashment, gross_salary, total_deductions, total_adjustments, net_salary, paid_days, extra_work_days, extra_work_pay, variable_pay, extra_components, leave_availed, casual_leave, earned_leave, el_balance, cl_left, leave_info_set, sheet_json, generated_by, generated_at, email_sent_at, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,NOW(),NULL,?)`,
    [id, r.emp_code, month, year, r.basic_pay, r.hra, r.conveyance_allowance, r.food_vouchers, r.insurance, r.other_deductions, r.incentive, r.el_pay, r.net_payable, r.total_deductions, r.total_adjustments, r.final_salary, r.paid_days, r.extra_work_days, r.extra_work_pay, r.variable_pay,
      (() => {
        const lines = [...(r.extra_components || []), ...(r.statutory || []).map((s: any) => ({ label: s.name, amount: s.employee, type: 'deduction' }))];
        return lines.length ? JSON.stringify(lines.map((x: any) => ({ label: x.label, amount: x.amount, type: x.type }))) : null;
      })(),
      // Leave Availed (Casual + Unpaid Leave of the month), Casual Leave (taken this month), Earned Leave (the EL given this month: the whole period's days in the last month of a Quarterly / Half Yearly / Yearly period), then the EL balance and the CL left
      r2n(n0(r.cl_month) + n0(r.upl_month)), n0(r.cl_month), n0(r.el_credited), n0(r.el_balance), n0(r.cl_left),
      JSON.stringify(r),
      generatedBy, status]
  );
  return id;
}

// A payslip cannot be made without the PAN and the bank account number. Returns emp_code -> what is missing.
export async function payslipMissing(codes: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!codes.length) return out;
  const rows = await query<RowDataPacket[]>(`SELECT emp_code, full_name, pan, account_number FROM employees WHERE emp_code IN (${codes.map(() => '?').join(',')})`, codes);
  const empty = (v: any) => ['', '-', 'na', 'n/a', 'null'].includes(String(v ?? '').trim().toLowerCase());
  for (const r of rows) {
    const miss = [empty(r.pan) && 'PAN', empty(r.account_number) && 'Account Number'].filter(Boolean).join(' and ');
    if (miss) out.set(String(r.emp_code), `${r.full_name || r.emp_code} (${r.emp_code}): ${miss} missing`);
  }
  return out;
}

// One payslip for every active employee with a salary structure who does not have one for the month yet.
export async function generatePayslipsForMonth(month: number, year: number, generatedBy: string, status: 'DRAFT' | 'APPROVED' = 'DRAFT') {
  // one payslip run per month at a time, so a double click or two people pressing the button cannot make two payslips for one employee
  const r = await withNamedLock(`payslips:${year}-${month}`, 30, () => generatePayslipsLocked(month, year, generatedBy, status));
  if (!r.locked) throw new Error('Another payslip run for this month is in progress. Try again in a moment.');
  return r.value!;
}

async function generatePayslipsLocked(month: number, year: number, generatedBy: string, status: 'DRAFT' | 'APPROVED') {
  const sheet = await computeSalarySheet(month, year);
  await ensurePayslipColumns();
  const results: { emp_code: string; status: string }[] = [];

  let existing = new Set<string>();
  if (sheet.length > 0) {
    const rows = await query<RowDataPacket[]>(
      `SELECT emp_code FROM payslips WHERE month=? AND year=? AND emp_code IN (${sheet.map(() => '?').join(',')})`,
      [month, year, ...sheet.map((r: any) => r.emp_code)]
    );
    existing = new Set(rows.map(r => r.emp_code));
  }
  const missing = await payslipMissing(sheet.map((r: any) => String(r.emp_code)));
  const blocked: string[] = [];
  for (const r of sheet) {
    if (existing.has(r.emp_code)) { results.push({ emp_code: r.emp_code, status: 'already_exists' }); continue; }
    const why = missing.get(String(r.emp_code));
    if (why) { blocked.push(why); results.push({ emp_code: r.emp_code, status: 'missing_details' }); continue; }
    await insertPayslipRow(r, month, year, generatedBy, status);
    results.push({ emp_code: r.emp_code, status: 'generated' });
  }
  const generated = results.filter(r => r.status === 'generated').length;
  return { generated, skipped: results.length - generated, blocked, results };
}

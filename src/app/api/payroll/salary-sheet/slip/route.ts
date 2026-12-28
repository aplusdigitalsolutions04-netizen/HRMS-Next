// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, checkPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { computeSalarySheet } from '@/lib/salary-sheet';
import { getPayslipSignatories } from '@/lib/payroll-calc';
import { payslipMissing } from '@/lib/payslip-draft';
import { generatePDF } from '@/lib/payslip-pdf';

// The salary slip of one employee for a month, made from the Salary Sheet as it is now (what is typed on the sheet is in it). Nothing is saved:
// it is a view, so HR can check a slip before the payslips are made. The payslip made later uses the same numbers.
//   GET ?emp_code=&month=&year=   ->  the PDF
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin' || !checkPermission(user, 'view_payroll')) return jsonError('Insufficient permissions', 403);
    const sp = new URL(req.url).searchParams;
    const empCode = String(sp.get('emp_code') || '').trim();
    const month = parseInt(sp.get('month') || ''), year = parseInt(sp.get('year') || '');
    if (!empCode || !(month >= 1 && month <= 12) || !year) return jsonError('emp_code, month and year are required', 422);

    const [r] = await computeSalarySheet(month, year, empCode);
    if (!r) return jsonError('This employee has no salary structure for the month', 404);
    const why = (await payslipMissing([String(r.emp_code)])).get(String(r.emp_code));
    if (why) return jsonError(`Salary slip not made. ${why}. Add it in Edit Employee first.`, 422);
    const emp = (await query<RowDataPacket[]>('SELECT full_name, designation, pay_mode, date_of_joining, account_number, bank_name, location, pan, uan FROM employees WHERE emp_code = ?', [empCode]))[0] || {};
    const company = (await query<RowDataPacket[]>('SELECT company_name, company_address, company_logo FROM company_settings LIMIT 1'))[0] || {};
    const lines = [...(r.extra_components || []), ...(r.statutory || []).map((s: any) => ({ label: s.name, amount: s.employee, type: 'deduction' }))];
    const buf = await generatePDF({
      emp_code: r.emp_code, month, year,
      basic_pay: r.basic_pay, hra: r.hra, conveyance_allowance: r.conveyance_allowance, food_vouchers: r.food_vouchers,
      medical_insurance: r.insurance, other_deductions: r.other_deductions, incentives: r.incentive, el_encashment: r.el_pay,
      gross_salary: r.net_payable, total_deductions: r.total_deductions, total_adjustments: r.total_adjustments, net_salary: r.final_salary,
      paid_days: r.paid_days, leave_availed: Math.round((r.cl_month + r.upl_month) * 100) / 100, casual_leave: r.cl_month, earned_leave: r.el_credited, el_balance: r.el_balance, cl_left: r.cl_left, leave_info_set: 1, extra_work_days: r.extra_work_days, extra_work_pay: r.extra_work_pay, variable_pay: r.variable_pay,
      extra_components: lines.length ? JSON.stringify(lines.map((x: any) => ({ label: x.label, amount: x.amount, type: x.type }))) : null,
      ...emp, ...company, ...(await getPayslipSignatories()),
    });
    return new Response(new Uint8Array(buf), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="Salary_Slip_${empCode}_${month}_${year}.pdf"` } });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);

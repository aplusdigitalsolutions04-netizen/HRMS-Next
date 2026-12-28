// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { computeSalarySheet, saveAdjustment, getMonthDaysMode } from '@/lib/salary-sheet';
import { auditFrom } from '@/lib/audit';
import { getSheetApproval } from '@/lib/salary-sheet-approval';

function period(searchParams: URLSearchParams) {
  const now = new Date();
  const month = parseInt(searchParams.get('month') || '') || now.getMonth() + 1;
  const year = parseInt(searchParams.get('year') || '') || now.getFullYear();
  return { month, year };
}

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'view_payroll')) return jsonError('Insufficient permissions', 403);
    const { month, year } = period(new URL(req.url).searchParams);
    if (month < 1 || month > 12) return jsonError('Invalid month', 422);
    const rows = await computeSalarySheet(month, year);
    return jsonSuccess({ month, year, month_days_mode: await getMonthDaysMode(), rows });
  } catch (e: any) { return jsonError(e, 500); }
}

// Body: { emp_code, month, year, incentive?, el_days?, variable_pay?, ew_days?, insurance?, other_deductions?, statutory? } (each number, or null to clear)
// null clears the override for that month.
async function PUT_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'generate_payslips')) return jsonError('Insufficient permissions', 403);

    const body = await req.json();
    const empCode = String(body.emp_code || '').trim();
    const month = parseInt(body.month);
    const year = parseInt(body.year);
    if (!empCode || !(month >= 1 && month <= 12) || !year) return jsonError('emp_code, month and year are required', 422);

    // while the sheet is with the Admin, only the Admin may change it
    const isAdmin = user.role === 'ADMIN';
    if (!isAdmin && (await getSheetApproval(month, year)).status === 'SENT') return jsonError('This sheet is with the Admin for approval, so it cannot be changed now', 409);
    const patch: Record<string, number | null> = {};
    for (const key of ['incentive', 'el_days', 'variable_pay', 'ew_days', 'insurance', 'other_deductions', 'statutory', 'el_show']) {
      if (!(key in body)) continue;
      if (body[key] === null || body[key] === '') { patch[key] = null; continue; }
      const v = Number(body[key]);
      if (isNaN(v) || v < 0) return jsonError(`${key} must be a non-negative number`, 422);
      patch[key] = v;
    }
    if (patch.el_show != null) {
      const [now] = await computeSalarySheet(month, year, empCode);
      if (now && patch.el_show > now.el_balance) return jsonError(`The EL balance is only ${now.el_balance} day(s)`, 422);
    }
    let admin;
    if (isAdmin) {
      const [r] = await computeSalarySheet(month, year, empCode);
      admin = { before: r ? { incentive: r.incentive, el_days: r.el_days, variable_pay: r.variable_pay, ew_days: r.extra_work_days, insurance: r.insurance, other_deductions: r.other_deductions, statutory: r.statutory_total, el_show: r.el_credited } : {} };
    }
    await saveAdjustment(empCode, month, year, patch, user.email, admin);
    await auditFrom(user, 'salary_adjustment_changed', 'salary', empCode, { month, year, ...patch });
    const [row] = await computeSalarySheet(month, year, empCode);
    return jsonSuccess({ message: 'Saved', row });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const PUT = withApiLog(PUT_handler);

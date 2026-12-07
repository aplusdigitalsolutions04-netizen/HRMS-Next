// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { getClRules } from '@/lib/leave-attendance';
import { getLeaveCodes } from '@/lib/leave-codes';

// Casual Leave of the employee under HR's rules (Settings > Attendance Settings): how much can still be taken now, how much was taken this month and this year.
//   monthly   days earned in a month          yearly   most days in a year (0 = no limit)
//   carry     unused days of the earlier months of the year can be used later (off: a month's days are for that month only)
//   afterMonths  CL can be used only after this many months from the joining date
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const emp = (await query<RowDataPacket[]>("SELECT emp_code, DATE_FORMAT(date_of_joining, '%Y-%m-%d') AS joined FROM employees WHERE email_id = ?", [user.email || user.id]))[0];
    if (!emp) return jsonError('Employee not found', 404);
    const rules = await getClRules();
    const lc = await getLeaveCodes();
    const now = new Date(); const y = now.getFullYear(), m = now.getMonth() + 1;
    const used = await query<RowDataPacket[]>(
      "SELECT MONTH(attendance_date) AS m, status, COUNT(*) AS n FROM attendance WHERE emp_code = ? AND YEAR(attendance_date) = ? AND status IN (?, ?) GROUP BY MONTH(attendance_date), status", [emp.emp_code, y, lc.paid, lc.paidHalf]);
    const w = (r: any) => Number(r.n) * (r.status === lc.paidHalf ? 0.5 : 1);
    let usedYear = 0, usedMonth = 0, usedYtd = 0;
    for (const r of used) { usedYear += w(r); if (Number(r.m) === m) usedMonth += w(r); if (Number(r.m) <= m) usedYtd += w(r); }

    const jm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(emp.joined || ''));
    const joinedAt = jm ? new Date(+jm[1], +jm[2] - 1, +jm[3]) : null;
    let eligible = true;
    if (rules.afterMonths > 0 && joinedAt) {
      const since = (y - joinedAt.getFullYear()) * 12 + (m - 1 - joinedAt.getMonth()) - (now.getDate() < joinedAt.getDate() ? 1 : 0);
      eligible = since >= rules.afterMonths;
    }
    const startMonth = joinedAt && joinedAt.getFullYear() === y ? joinedAt.getMonth() + 1 : 1;
    let available = rules.carry ? rules.monthly * Math.max(1, m - startMonth + 1) - usedYtd : rules.monthly - usedMonth;
    if (rules.yearly > 0) available = Math.min(available, rules.yearly - usedYear);
    if (!eligible) available = 0;
    const r1 = (v: number) => Math.round(Math.max(0, v) * 100) / 100;
    return jsonSuccess({ year: y, available: r1(available), used_month: r1(usedMonth), used_year: r1(usedYear), monthly: rules.monthly, yearly: rules.yearly, carry: rules.carry, eligible, after_months: rules.afterMonths });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);

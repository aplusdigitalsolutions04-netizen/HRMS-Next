// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { attendanceSource, cleanRemark, changesForMonth } from '@/lib/attendance-changes';

// GET ?emp_code=&month=&year=  every day of one employee's month, for the "View attendance" button on the Salary Sheet
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user || user.type !== 'admin') return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'view_payroll')) return jsonError('Insufficient permissions', 403);
    const sp = new URL(req.url).searchParams;
    const code = (sp.get('emp_code') || '').trim(), month = parseInt(sp.get('month') || ''), year = parseInt(sp.get('year') || '');
    if (!code || !(month >= 1 && month <= 12) || !year) return jsonError('emp_code, month and year are required', 422);
    const rows = await query<RowDataPacket[]>(
      "SELECT DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d, day, in_time, out_time, working_hours, status, remark FROM attendance WHERE emp_code = ? AND MONTH(attendance_date) = ? AND YEAR(attendance_date) = ? ORDER BY attendance_date",
      [code, month, year]);
    const emp = (await query<RowDataPacket[]>('SELECT full_name FROM employees WHERE emp_code = ? AND is_deleted = 0', [code]))[0];
    const changes = await changesForMonth(month, year, code);
    return jsonSuccess({ emp_code: code, name: emp?.full_name || '', days: rows.map(r => ({ ...r, source: attendanceSource(r.remark), remark: cleanRemark(r.remark), changes: changes[`${code}|${r.d}`] || [] })) });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);

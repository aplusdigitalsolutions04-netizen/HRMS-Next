// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, hasAnyPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { computeSalarySheet } from '@/lib/salary-sheet';
import { getLeaveYearStart, fyOf, fyStartDate, fyLabel } from '@/lib/leave-year';
import { getLeaveCodes } from '@/lib/leave-codes';
import { employeeCodesWithout, attendanceCodesByBehavior, attendanceByBehavior } from '@/lib/status-master';

// Leave Overview: every employee on one line for the leave year so far: leave taken (CL, unpaid, half days), CL used / left, EL balance, WFH days, waiting requests.
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user || user.type !== 'admin') return jsonError('Not authenticated', 401);
    if (!hasAnyPermission(user, ['view_leave', 'approve_leave'])) return jsonError('Insufficient permissions', 403);
    const now = new Date();
    const ys = await getLeaveYearStart();
    const fy = fyOf(now.getFullYear(), now.getMonth() + 1, ys);
    const from = fyStartDate(fy, ys);
    const pad = (v: number) => String(v).padStart(2, '0');
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const codes = await getLeaveCodes();
    const halfCode = (await attendanceByBehavior('half_day'))?.code || 'HD';
    const excluded = await employeeCodesWithout('in_attendance');
    const wfhCodes = await attendanceCodesByBehavior('wfh');

    // ?emp_code=: one person's detail: the month-by-month leave of the year and the latest requests
    const one = (new URL(req.url).searchParams.get('emp_code') || '').trim();
    if (one) {
      const mrows = await query<RowDataPacket[]>(
        "SELECT DATE_FORMAT(attendance_date, '%Y-%m') AS ym, status, COUNT(*) AS c FROM attendance WHERE emp_code = ? AND attendance_date BETWEEN ? AND ? AND status IN (?, ?, ?, ?) GROUP BY ym, status",
        [one, from, today, codes.paid, codes.paidHalf, codes.unpaid, halfCode]);
      const months: Record<string, { cl: number; upl: number; half: number }> = {};
      for (const r of mrows) {
        const m = months[r.ym] || (months[r.ym] = { cl: 0, upl: 0, half: 0 });
        if (r.status === codes.paid) m.cl += Number(r.c); else if (r.status === codes.paidHalf) m.cl += Number(r.c) * 0.5; else if (r.status === codes.unpaid) m.upl += Number(r.c); else if (r.status === halfCode) m.half += Number(r.c);
      }
      const requests = await query<RowDataPacket[]>(
        "SELECT lr.leave_type, DATE_FORMAT(lr.start_date, '%Y-%m-%d') AS s, DATE_FORMAT(lr.end_date, '%Y-%m-%d') AS e, lr.duration, lr.status FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE e.emp_code = ? ORDER BY lr.start_date DESC LIMIT 8", [one]);
      return jsonSuccess({ months, requests });
    }

    const emps = await query<RowDataPacket[]>(
      `SELECT emp_code, full_name, designation FROM employees WHERE is_deleted = 0 AND emp_code IS NOT NULL AND emp_code <> '' ${excluded.length ? `AND status NOT IN (${excluded.map(() => '?').join(',')})` : ''} ORDER BY LOWER(TRIM(full_name))`, excluded);
    const att = await query<RowDataPacket[]>(
      "SELECT emp_code, status, COUNT(*) AS c FROM attendance WHERE attendance_date BETWEEN ? AND ? GROUP BY emp_code, status", [from, today]);
    const by = new Map<string, Record<string, number>>();
    for (const a of att) { const m = by.get(a.emp_code) || {}; m[a.status] = Number(a.c); by.set(a.emp_code, m); }
    const pend = await query<RowDataPacket[]>("SELECT e.emp_code, COUNT(*) AS c FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.status = 'Pending' GROUP BY e.emp_code");
    const pendBy = new Map(pend.map(p => [p.emp_code, Number(p.c)]));
    const last = await query<RowDataPacket[]>("SELECT e.emp_code, DATE_FORMAT(MAX(lr.end_date), '%Y-%m-%d') AS d FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.status = 'Approved' GROUP BY e.emp_code");
    const lastBy = new Map(last.map(p => [p.emp_code, p.d]));
    // CL used / left and the EL balance are the figures of the Salary Sheet (same rules), for the people who have a salary structure
    const sheet = new Map<string, any>();
    for (const r of await computeSalarySheet(now.getMonth() + 1, now.getFullYear()).catch(() => [])) sheet.set(r.emp_code, r);

    const rows = emps.map(e => {
      const m = by.get(e.emp_code) || {};
      const cl = (m[codes.paid] || 0) + (m[codes.paidHalf] || 0) * 0.5;
      const upl = m[codes.unpaid] || 0;
      const half = m[halfCode] || 0;
      const wfh = wfhCodes.reduce((t, c) => t + (m[c] || 0), 0);
      const s = sheet.get(e.emp_code);
      return {
        emp_code: e.emp_code, name: e.full_name || '', designation: e.designation || '',
        leave_taken: Math.round((cl + upl + half * 0.5) * 100) / 100,
        cl_used: s ? s.cl_used : Math.round(cl * 100) / 100, cl_left: s ? s.cl_left : null,
        upl, half, wfh, el_balance: s ? s.el_balance : null,
        pending: pendBy.get(e.emp_code) || 0, last_leave: lastBy.get(e.emp_code) || '',
      };
    });
    return jsonSuccess({ year_label: fyLabel(fy, ys), from, to: today, rows });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);

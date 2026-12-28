import { deptSql } from '@/lib/emp-dept';
import { withApiLog } from '@/lib/api-log';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, checkPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { employeeCodesWithout } from '@/lib/status-master';
import { attendanceSource, cleanRemark } from '@/lib/attendance-changes';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 });

    // Matches the ADMIN_HR_STAFF access level the frontend routes this page at.
    if (!checkPermission(user, 'view_attendance')) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const month = searchParams.get('month') || new Date().getMonth() + 1;
    const year = searchParams.get('year') || new Date().getFullYear();

    // Start from employees (not attendance) so employees with no punches yet
    // this month still show up. Exclude only employees who have actually left
    // the company ('dropped') - 'pending' employees (portal login not yet
    // approved) can still have real punch data and should still show.
    // Unioned with attendance rows whose emp_code has no employees record at
    // all (e.g. synced from TeamOffice for someone not yet registered in HR)
    // - those wouldn't otherwise appear since the first half is driven by
    // the employees table.
    // Employees whose status is switched off for "In attendance" (Settings > Status Master) are left out.
    const excluded = await employeeCodesWithout('in_attendance');
    const excludeSql = excluded.length ? `AND e.status NOT IN (${excluded.map(() => '?').join(',')})` : '';
    const sql = `
      SELECT
        e.emp_code, e.full_name AS name, COALESCE(${deptSql('e')}, e.designation) AS department,
        a.id, DATE_FORMAT(a.attendance_date, '%Y-%m-%d') AS attendance_date, a.day, a.in_time, a.out_time, a.working_hours, a.status, a.remark
      FROM employees e
      LEFT JOIN attendance a
        ON a.emp_code = e.emp_code
        AND MONTH(a.attendance_date) = ? AND YEAR(a.attendance_date) = ?
        AND a.attendance_date <= CURDATE()
      WHERE e.is_deleted = 0 ${excludeSql}

      UNION ALL

      SELECT
        a.emp_code, a.name, a.department,
        a.id, DATE_FORMAT(a.attendance_date, '%Y-%m-%d') AS attendance_date, a.day, a.in_time, a.out_time, a.working_hours, a.status, a.remark
      FROM attendance a
      LEFT JOIN employees e ON e.emp_code = a.emp_code
      WHERE e.emp_code IS NULL
        AND MONTH(a.attendance_date) = ? AND YEAR(a.attendance_date) = ?
        AND a.attendance_date <= CURDATE()

      ORDER BY name ASC, attendance_date DESC
    `;

    const records = await query<RowDataPacket[]>(sql, [month, year, ...excluded, month, year]);

    // leave that was applied for but is not approved yet: its days are flagged so an Absent day under it stands out
    const pend = await query<RowDataPacket[]>(
      `SELECT e.emp_code, DATE_FORMAT(lr.start_date, '%Y-%m-%d') AS s, DATE_FORMAT(lr.end_date, '%Y-%m-%d') AS en, lr.skip_dates
       FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id
       WHERE lr.status = 'Pending' AND lr.end_date >= STR_TO_DATE(CONCAT(?, '-', ?, '-01'), '%Y-%m-%d') AND lr.start_date <= LAST_DAY(STR_TO_DATE(CONCAT(?, '-', ?, '-01'), '%Y-%m-%d'))`,
      [year, month, year, month]).catch(() => [] as RowDataPacket[]);
    const pendBy = new Map<string, any[]>();
    for (const p of pend) { const a = pendBy.get(p.emp_code) || []; a.push(p); pendBy.set(p.emp_code, a); }
    const isPending = (x: any) => (pendBy.get(x.emp_code) || []).some(p => x.attendance_date >= p.s && x.attendance_date <= p.en && !String(p.skip_dates || '').split(',').includes(x.attendance_date));

    return NextResponse.json({ success: true, data: records.map((x: any) => ({ ...x, source: attendanceSource(x.remark), remark: cleanRemark(x.remark), pending_leave: !!x.attendance_date && isPending(x) })) });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e?.message || 'Server error' }, { status: 500 });
  }
}

export const GET = withApiLog(GET_handler);

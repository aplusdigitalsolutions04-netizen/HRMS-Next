import { withApiLog } from '@/lib/api-log';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/utils';
import { query } from '@/lib/db';
import { monthFigures, emptyFigures } from '@/lib/attendance-month';
import { RowDataPacket } from 'mysql2';
import { deptSql } from '@/lib/emp-dept';
import { attendanceSource, changesForMonth, monthVerified } from '@/lib/attendance-changes';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Not authenticated' }, { status: 401 });
    // Matches the ADMIN_HR-only access level '/attendance/update' is routed at.
    if (!requireRole(user, ['HR'])) {
      return NextResponse.json({ detail: 'Insufficient permissions' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const empCode = searchParams.get('emp_code');
    if (!empCode) return NextResponse.json({ detail: 'emp_code is required' }, { status: 422 });

    const month = parseInt(searchParams.get('month') || '') || (new Date().getMonth() + 1);
    const year = parseInt(searchParams.get('year') || '') || new Date().getFullYear();

    const emp = await query<RowDataPacket[]>('SELECT full_name FROM employees WHERE emp_code = ?', [empCode]);
    if (emp.length === 0) return NextResponse.json({ detail: 'Employee not found' }, { status: 404 });

    const days = await query<RowDataPacket[]>(
      `SELECT id, emp_code, department, attendance_date, day, in_time, out_time, working_hours, status, remark, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d
       FROM attendance
       WHERE emp_code = ? AND MONTH(attendance_date) = ? AND YEAR(attendance_date) = ?
       ORDER BY attendance_date ASC`,
      [empCode, month, year]
    );

    const department = days.find((d) => d.department)?.department || (await query<RowDataPacket[]>(`SELECT ${deptSql('e')} AS d FROM employees e WHERE e.emp_code = ?`, [empCode]))[0]?.d || '';
    const f = await monthFigures(month, year);
    const figures = f.byCode.get(empCode) || emptyFigures(f.total_days, f.working_days, f.expected_hours);

    const changes = await changesForMonth(month, year, empCode);
    const verified = await monthVerified(empCode, month, year);
    return NextResponse.json({
      verified,
      emp_code: empCode,
      full_name: emp[0].full_name,
      department,
      month, year,
      figures: { ...figures, daily_hours: f.daily },
      days: days.map((x) => { const { remark, d, ...rest } = x as any; return { ...rest, source: attendanceSource(remark), remark: remark || null, changes: changes[`${empCode}|${d}`] || [] }; }),
    });
  } catch (e: any) {
    return NextResponse.json({ detail: e?.message || 'Server error' }, { status: 500 });
  }
}

export const GET = withApiLog(GET_handler);

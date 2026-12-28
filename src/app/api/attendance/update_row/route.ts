import { withApiLog } from '@/lib/api-log';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole, calcHours } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';
import { recalcAttendanceSummary } from '@/lib/attendance-summary';
import { logAttendanceChange } from '@/lib/attendance-changes';

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ success: false, detail: 'Not authenticated' }, { status: 401 });
    // Matches the ADMIN_HR-only access level '/attendance/update' is routed at.
    if (!requireRole(user, ['HR'])) {
      return NextResponse.json({ success: false, detail: 'Insufficient permissions' }, { status: 403 });
    }

    const ct = req.headers.get('content-type') || '';
    let body: Record<string, string>;
    if (ct.includes('application/json')) {
      body = await req.json();
    } else {
      const text = await req.text();
      body = Object.fromEntries(new URLSearchParams(text));
    }

    const attendanceId = body.attendance_id;
    const status = body.status;
    if (!attendanceId || !status) {
      return NextResponse.json({ success: false, detail: 'attendance_id and status are required' }, { status: 422 });
    }

    const rows = await query<RowDataPacket[]>("SELECT id, emp_code, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d, in_time, out_time, status FROM attendance WHERE id = ?", [attendanceId]);
    if (rows.length === 0) return NextResponse.json({ success: false, detail: 'Attendance record not found' }, { status: 404 });

    // a verified month is locked until its verification is taken back
    const [vy, vm] = String(rows[0].d).split('-').map(Number);
    const locked = await query<RowDataPacket[]>('SELECT id FROM attendance_summary WHERE employee_code=? AND MONTH(attendance_from_date)=? AND YEAR(attendance_from_date)=? AND is_verified=1 LIMIT 1', [rows[0].emp_code, vm, vy]);
    if (locked.length > 0) return NextResponse.json({ success: false, detail: 'This month is verified. Remove the verification on the Attendance Summary page to change it.' }, { status: 409 });

    const inTime = body.in_time && body.in_time !== '--:--' ? body.in_time : null;
    const outTime = body.out_time && body.out_time !== '--:--' ? body.out_time : null;
    const workingHours = parseFloat(calcHours(inTime || undefined, outTime || undefined)) || 0;

    await execute(
      "UPDATE attendance SET in_time=?, out_time=?, working_hours=?, status=?, remark='Manual entry by HR', created_by=?, is_status=1 WHERE id=?",
      [inTime, outTime, workingHours, status, user.email, attendanceId]
    );
    await logAttendanceChange(rows[0].emp_code, rows[0].d, { in_time: rows[0].in_time, out_time: rows[0].out_time, status: rows[0].status }, { in_time: inTime, out_time: outTime, status }, user.email, 'manual', body.reason || null);
    // the month in the Attendance Summary follows the corrected day at once
    const [yy, mm] = String(rows[0].d).split('-').map(Number);
    if (yy && mm) await recalcAttendanceSummary(rows[0].emp_code, mm, yy);

    await auditFrom(user, 'attendance_updated', 'attendance', rows[0].emp_code, { date: rows[0].d, from: { in: rows[0].in_time, out: rows[0].out_time, status: rows[0].status }, to: { in: inTime, out: outTime, status } });
    return NextResponse.json({ success: true, message: 'Attendance updated' });
  } catch (e: any) {
    return NextResponse.json({ success: false, detail: e?.message || 'Server error' }, { status: 500 });
  }
}

export const POST = withApiLog(POST_handler);

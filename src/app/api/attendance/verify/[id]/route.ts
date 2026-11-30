import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, now, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';

async function POST_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'verify_attendance')) return jsonError('Insufficient permissions', 403);
    const { id } = await params;

    const rows = await query<RowDataPacket[]>('SELECT id FROM attendance_summary WHERE id=?', [id]);
    if (rows.length === 0) return jsonError('Attendance summary not found', 404);

    const t = now();
    await execute('UPDATE attendance_summary SET is_verified=1, verified_by=?, verified_on=? WHERE id=?', [user.email, t, id]);
    await auditFrom(user, 'attendance_verified', 'attendance_summary', id, null);
    return jsonSuccess({ message: 'Attendance verified' });
  } catch (e: any) { return jsonError(e, 500); }
}

// Takes the verification back, so the month can be corrected again
async function DELETE_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'verify_attendance')) return jsonError('Insufficient permissions', 403);
    const { id } = await params;
    const rows = await query<RowDataPacket[]>('SELECT id, employee_code, attendance_from_date FROM attendance_summary WHERE id=?', [id]);
    if (rows.length === 0) return jsonError('Attendance summary not found', 404);
    await execute('UPDATE attendance_summary SET is_verified=0, verified_by=NULL, verified_on=NULL WHERE id=?', [id]);
    await auditFrom(user, 'attendance_unverified', 'attendance_summary', id, { employee_code: rows[0].employee_code });
    return jsonSuccess({ message: 'Verification removed' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const POST = withApiLog(POST_handler);
export const DELETE = withApiLog(DELETE_handler);

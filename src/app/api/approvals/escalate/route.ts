// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, createNotification } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { leaveIdOf } from '@/lib/public-id';
import { getStep, canActOnStep, recordAction } from '@/lib/approvalEngine';
import { adminRecipients, sendRequestMail, appUrl } from '@/lib/request-mail';
import { auditFrom } from '@/lib/audit';

// "Send to Admin": the person at a step whose rule says they may send the request up passes it to the next step instead of deciding it.
const KINDS: Record<string, { table: string; perm: string; label: string; link: string; empSql: string }> = {
  leave: { table: 'leave_requests', perm: 'approve_leave', label: 'Leave', link: '/leave/manage', empSql: 'employee_id' },
  wfh: { table: 'wfh_requests', perm: 'approve_wfh', label: 'Work From Home', link: '/wfh/manage', empSql: 'employee_id' },
  regularization: { table: 'attendance_regularizations', perm: 'approve_regularization', label: 'Attendance correction', link: '/attendance/corrections', empSql: 'emp_code' },
};

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const body = await req.json();
    const k = KINDS[String(body.kind || '')];
    if (!k) return jsonError('Unknown request type', 422);
    const note = String(body.note || '').trim().slice(0, 500);
    const id = body.kind === 'leave' ? await leaveIdOf(String(body.id || '')) : String(body.id || '');
    if (!id) return jsonError('Request not found', 404);

    const rows = await query<RowDataPacket[]>(`SELECT * FROM ${k.table} WHERE id = ?`, [id]);
    const r = rows[0];
    if (!r) return jsonError('Request not found', 404);
    if (String(r.status) !== 'Pending') return jsonError('This request has already been decided', 409);
    const emp = (await query<RowDataPacket[]>(body.kind === 'regularization' ? 'SELECT id, full_name FROM employees WHERE emp_code = ?' : 'SELECT id, full_name FROM employees WHERE id = ?', [r[k.empSql]]))[0];
    const step = r.workflow_id && r.current_step ? await getStep(r.workflow_id, r.current_step) : null;
    if (!step || !Number(step.escalate_to_next)) return jsonError('This request cannot be sent up from here', 409);
    if (!emp || !(await canActOnStep(step, user, String(emp.id), k.perm))) return jsonError('Insufficient permissions', 403);
    const next = await getStep(r.workflow_id, r.current_step + 1);
    if (!next) return jsonError('There is no step above this one', 409);

    await recordAction(body.kind, id, r.current_step, user, 'ESCALATED', note || undefined);
    await execute(`UPDATE ${k.table} SET current_step = ? WHERE id = ?`, [r.current_step + 1, id]);
    const toAdmin = next.approver_type === 'ADMIN';
    const who = emp.full_name || '';
    createNotification(`${k.label} needs ${toAdmin ? 'Admin' : 'approval'}`, `${who}'s ${k.label.toLowerCase()} request was sent up by ${user.name || user.email}${note ? ': ' + note : '.'}`, 'approval_escalated', String(id), true, null);
    createNotification(`${k.label} update`, `Your ${k.label.toLowerCase()} request was sent to the ${toAdmin ? 'Admin' : 'next approver'} for a decision.`, 'approval_escalated', String(id), false, String(emp.id));
    if (toAdmin) {
      const a = await adminRecipients();
      if (a.to) sendRequestMail({ kind: body.kind === 'regularization' ? 'missed_punch' : body.kind, event: 'to_hr', to: a.to, vars: { employee_name: who, request_type: k.label, remarks: note, reason: r.reason || '', from_date: String(r.start_date || r.attendance_date || '').slice(0, 10), to_date: String(r.end_date || '').slice(0, 10), date: String(r.attendance_date || '').slice(0, 10), review_link: `${appUrl()}${k.link}` }, asUser: { id: user.id, type: user.type } });
    }
    await auditFrom(user, 'approval_sent_up', k.table, String(id), { to: next.approver_type, note });
    return jsonSuccess({ message: toAdmin ? 'Sent to HR.' : 'Sent to the next approver.' });
  } catch (e: any) { return jsonError(e, 500); }
}
export const POST = withApiLog(POST_handler);

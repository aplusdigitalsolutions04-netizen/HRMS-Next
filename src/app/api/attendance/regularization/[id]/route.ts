// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, uuidv4, calcHours, createNotification } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { correctionWindow } from '@/lib/attendance-rules';
import { getCorrectionTypes, infoOf, mailKindOf } from '@/lib/correction-types';
import { getHalfDayThreshold, resolveAttendanceStatus } from '@/lib/teamoffice';
import { isHoliday } from '@/lib/holidays';
import { recalcAttendanceSummary } from '@/lib/attendance-summary';
import { auditFrom } from '@/lib/audit';
import { logAttendanceChange, monthVerified } from '@/lib/attendance-changes';
import { getStep, getMaxStep, canActOnStep, recordAction, endsOnApprove } from '@/lib/approvalEngine';
import { sendRequestMail, mailRequestDecision, hrRecipients, adminRecipients, managerOf, appUrl, requestHasActions, mailApproverOfUpdate } from '@/lib/request-mail';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Decision on a missed-punch or late-coming request. The reporting manager decides first, then HR.
// Rejecting at any step ends the request. The final approval of a missed punch corrects the day's
// attendance on the spot (times, hours and status worked out like a normal punch day, so a Saturday punch
// becomes Extra Work and a short day a Half Day), marked as a manual entry so the TeamOffice sync never undoes
// it. A late-coming request is only recorded as approved (nothing in attendance changes).
async function POST_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);

    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const action = body.action === 'reject' ? 'reject' : body.action === 'approve' ? 'approve' : '';
    if (!action) return jsonError('action must be approve or reject', 422);
    const note = String(body.note || '').trim().slice(0, 300);

    const rows = await query<RowDataPacket[]>("SELECT *, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d FROM attendance_regularizations WHERE id = ?", [id]);
    if (rows.length === 0) return jsonError('Request not found', 404);
    const r = rows[0];
    if (r.status !== 'Pending') return jsonError('This request was already decided', 409);
    if (action === 'reject' && !note) return jsonError('Please write a short reason for rejecting', 422);

    const emp = (await query<RowDataPacket[]>('SELECT id, full_name, email_id FROM employees WHERE emp_code = ?', [r.emp_code]))[0];
    const tinfo = infoOf(await getCorrectionTypes(false), String(r.request_type));
    const late = tinfo.mode === 'single';
    const kind = mailKindOf(tinfo.mode);

    // Who may act: the person of the current step; requests without a workflow use the HR permission.
    const step = r.workflow_id && r.current_step ? await getStep(r.workflow_id, r.current_step) : null;
    if (step) {
      if (!emp || !(await canActOnStep(step, user, String(emp.id), 'approve_regularization'))) return jsonError('Insufficient permissions', 403);
    } else if (user.type !== 'admin' || !(checkPermission(user, 'approve_regularization') || checkPermission(user, 'upload_attendance'))) {
      return jsonError('Insufficient permissions', 403);
    }

    const mgr = emp ? await managerOf(String(emp.id)) : null;
    const vars = {
      employee_name: emp?.full_name || r.emp_code, emp_code: r.emp_code, request_type: r.request_type, date: r.d,
      time_label: late ? tinfo.time_label : '', in_time: r.in_time || '', out_time: late ? '' : (r.out_time || ''), reason: r.reason || '-', manager_name: mgr?.full_name || '', remarks: note,
    };
    const mailAs = { id: user.id, type: user.type };
    const label = late ? String(r.request_type) : (r.request_type === 'Missed punch' ? 'Attendance correction' : String(r.request_type));
    await recordAction('regularization', id, r.current_step || 0, user, action === 'approve' ? 'APPROVED' : 'REJECTED', note || undefined);

    if (action === 'reject') {
      await execute("UPDATE attendance_regularizations SET status='Rejected', reviewed_by=?, reviewed_on=NOW(), review_note=? WHERE id=?", [user.email || String(user.id), note, id]);
      await auditFrom(user, 'attendance_request_rejected', 'attendance', r.emp_code, { type: r.request_type, date: r.d, note });
      if (emp) {
        createNotification(`${label} rejected`, `Your ${label.toLowerCase()} request for ${r.d} was rejected: ${note}`, 'regularization', id, false, String(emp.id));
        void mailRequestDecision({ kind, event: 'rejected', employeeEmail: emp.email_id, vars });
      }
      return jsonSuccess({ message: 'Rejected.' });
    }

    // Approved by the manager: move on to HR.
    const maxStep = r.workflow_id ? await getMaxStep(r.workflow_id) : 0;
    if (step && !endsOnApprove(step, r.current_step, maxStep)) {
      await execute('UPDATE attendance_regularizations SET current_step=?, review_note=? WHERE id=?', [r.current_step + 1, note || null, id]);
      const nextStep = await getStep(r.workflow_id, r.current_step + 1);
      const toAdmin = nextStep?.approver_type === 'ADMIN';
      const hr = toAdmin ? await adminRecipients() : await hrRecipients();
      if (hr.to) sendRequestMail({ kind, event: 'to_hr', to: hr.to, bcc: hr.bcc || undefined, vars: { ...vars, review_link: `${appUrl()}/attendance/corrections` }, asUser: mailAs });
      createNotification(`${label} needs ${toAdmin ? 'Admin' : 'HR'} approval`, `${vars.employee_name}'s ${label.toLowerCase()} request for ${r.d} was approved by the manager.`, 'regularization_request', id, true, null);
      if (emp) createNotification(`${label} update`, `Your ${label.toLowerCase()} request for ${r.d} was approved by your manager and sent to the next approver.`, 'regularization', id, false, String(emp.id));
      await auditFrom(user, 'attendance_request_manager_approved', 'attendance', r.emp_code, { type: r.request_type, date: r.d });
      return jsonSuccess({ message: 'Approved and sent to the next approver.' });
    }

    // Final approval.
    if (!late) {
      const hours = parseFloat(calcHours(r.in_time, r.out_time)) || 0;
      const { status } = await resolveAttendanceStatus({
        rawStatus: '', inTime: r.in_time, outTime: r.out_time, hours, threshold: await getHalfDayThreshold(),
        isHoliday: await isHoliday(r.d), date: r.d,
      });
      const day = DAYS[new Date(r.d + 'T00:00:00Z').getUTCDay()];
      const remark = `Manual entry - attendance correction approved by HR`;
      const [vy, vm] = r.d.split('-').map(Number);
      if (await monthVerified(r.emp_code, vm, vy)) return jsonError('This month is verified. Remove the verification on the Attendance Summary page, then approve the correction.', 409);
      const ex = await query<RowDataPacket[]>('SELECT id, in_time, out_time, status FROM attendance WHERE emp_code = ? AND attendance_date = ?', [r.emp_code, r.d]);
      if (ex.length > 0) {
        await execute('UPDATE attendance SET in_time=?, out_time=?, working_hours=?, status=?, remark=?, is_status=1 WHERE id=?', [r.in_time, r.out_time, hours, status, remark, ex[0].id]);
      } else {
        await execute(
          'INSERT INTO attendance (id, emp_code, name, department, attendance_date, day, in_time, out_time, working_hours, status, remark, created_by, is_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)',
          [uuidv4(), r.emp_code, emp?.full_name || null, null, r.d, day, r.in_time, r.out_time, hours, status, remark, user.email]
        );
      }
      await logAttendanceChange(r.emp_code, r.d, ex[0] || null, { in_time: r.in_time, out_time: r.out_time, status }, user.email, 'correction', note || r.reason || null);
      const [yy, mm] = r.d.split('-').map(Number);
      await recalcAttendanceSummary(r.emp_code, mm, yy);
    }

    await execute("UPDATE attendance_regularizations SET status='Approved', reviewed_by=?, reviewed_on=NOW(), review_note=? WHERE id=?", [user.email || String(user.id), note || null, id]);
    await auditFrom(user, late ? 'attendance_request_approved' : 'attendance_correction_approved', 'attendance', r.emp_code, { date: r.d, in: r.in_time, out: r.out_time, note });
    if (emp) {
      createNotification(
        `${label} approved`,
        late ? `Your ${String(r.request_type).toLowerCase()} request for ${r.d} was approved.` : `Your attendance for ${r.d} was corrected (${r.in_time} - ${r.out_time}).`,
        'regularization', id, false, String(emp.id)
      );
      void mailRequestDecision({ kind, event: 'approved', employeeEmail: emp.email_id, vars });
    }
    return jsonSuccess({ message: late ? 'Approved.' : 'Approved - attendance corrected.' });
  } catch (e: any) { return jsonError(e, 500); }
}

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;

// The employee changes their own missed-punch / late-coming request while nobody has acted on it yet.
async function PUT_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user || user.type !== 'employee') return jsonError('Not authenticated', 401);
    const { id } = await params;
    const rows = await query<RowDataPacket[]>('SELECT * FROM attendance_regularizations WHERE id = ?', [id]);
    if (rows.length === 0) return jsonError('Request not found', 404);
    const r = rows[0];
    if (r.emp_code !== user.emp_code) return jsonError('Not authorized to change this request', 403);
    if (r.status !== 'Pending') return jsonError('Only a pending request can be changed', 409);
    if (await requestHasActions('regularization', id)) return jsonError('This request was already reviewed, so it cannot be changed now', 409);

    const b = await req.json();
    const tinfo = infoOf(await getCorrectionTypes(false), String(r.request_type));
    const late = tinfo.mode === 'single';
    const date = String(b.attendance_date || '').slice(0, 10), inTime = String(b.in_time || '').trim(), outTime = String(b.out_time || '').trim(), reason = String(b.reason || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return jsonError('Pick the date', 422);
    if (late ? !HHMM.test(inTime) : (!HHMM.test(inTime) || !HHMM.test(outTime))) return jsonError(late ? 'Enter the time you arrived (HH:MM)' : 'Enter both the in time and the out time (HH:MM)', 422);
    if (reason.length < 5) return jsonError('Please give a reason (at least a few words)', 422);
    const d = new Date(date + 'T00:00:00'); const today = new Date(); today.setHours(0, 0, 0, 0);
    if (isNaN(d.getTime()) || d > today) return jsonError('You cannot raise a request for a future date', 422);
    const win = await correctionWindow(date, r.emp_code);
    if (!win.open) return jsonError(win.message, 403);
    const dup = await query<RowDataPacket[]>("SELECT id FROM attendance_regularizations WHERE emp_code = ? AND attendance_date = ? AND request_type = ? AND status = 'Pending' AND id <> ?", [r.emp_code, date, r.request_type, id]);
    if (dup.length > 0) return jsonError('You already have a pending request of this kind for this date', 409);

    await execute('UPDATE attendance_regularizations SET attendance_date=?, in_time=?, out_time=?, reason=? WHERE id=?', [date, inTime, late ? null : outTime, reason, id]);
    const who = (await query<RowDataPacket[]>('SELECT full_name FROM employees WHERE id = ?', [user.id]))[0]?.full_name || user.emp_code;
    void mailApproverOfUpdate({
      kind: mailKindOf(tinfo.mode), workflowId: r.workflow_id, currentStep: r.current_step, employeeId: String(user.id), asUser: { id: user.id, type: user.type },
      vars: { employee_name: who, emp_code: user.emp_code, request_type: r.request_type, time_label: late ? tinfo.time_label : '', date, in_time: inTime, out_time: late ? '' : outTime, reason },
      category: 'regularization', refId: String(id), title: `${r.request_type} request changed`,
      text: `${who} changed a ${r.request_type.toLowerCase()} request for ${date}.`,
      hrLink: `${appUrl()}/attendance/corrections`, managerLink: `${appUrl()}/`,
    });
    await auditFrom(user, 'attendance_request_edited', 'attendance', r.emp_code, { type: r.request_type, date });
    return jsonSuccess({ message: 'Request updated' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const POST = withApiLog(POST_handler);
export const PUT = withApiLog(PUT_handler);

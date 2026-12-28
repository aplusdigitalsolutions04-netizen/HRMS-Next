// @ts-nocheck
import { randomUUID } from 'crypto';
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, createNotification } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { activeLeaveTypes } from '@/lib/masters';
import { checkLeaveDoc, saveLeaveDoc } from '@/lib/leave-docs';
import { mailRequestApplied, managerOf, appUrl, requestsMailReady, parseAddressList } from '@/lib/request-mail';
import { initApproval, getStep, ensureManagerHrWorkflow } from '@/lib/approvalEngine';
import { workflowKeyFor } from '@/lib/approval-rules';

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    
    let body;
    const ct = req.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      body = await req.json();
    } else {
      const fd = await req.formData();
      body = Object.fromEntries(fd.entries());
    }
    
    if (!body.leave_type || !body.start_date) {
      return jsonError('Leave type and the date are required', 422);
    }
    if (!body.end_date) body.end_date = body.start_date; // one day
    
    if (!(await activeLeaveTypes()).includes(String(body.leave_type))) return jsonError('Please pick a leave type from the list', 422);

    // the attached supporting document (optional): checked before anything is saved
    const docFile = body.supporting_doc && typeof body.supporting_doc !== 'string' && body.supporting_doc.size > 0 ? body.supporting_doc : null;
    if (docFile) { const bad = await checkLeaveDoc(docFile); if (bad) return jsonError(bad, 422); }

    // Cc / Bcc: several addresses are fine; every one must be a real address
    const ccP = parseAddressList(body.cc), bccP = parseAddressList(body.bcc);
    if (ccP.bad) return jsonError(`"${ccP.bad}" in Email CC is not a valid email address`, 422);
    if (bccP.bad) return jsonError(`"${bccP.bad}" in Email BCC is not a valid email address`, 422);
    const ccList = ccP.list.join(','), bccList = bccP.list.join(',');

    const emp = await query<RowDataPacket[]>('SELECT id, full_name, emp_code FROM employees WHERE email_id = ?', [user.email || user.id]);
    if (emp.length === 0) return jsonError('Employee not found', 404);
    
    const f = new Date(body.start_date);
    const t = new Date(body.end_date);
    const diff = Math.max(1, Math.ceil((t.getTime() - f.getTime()) / (1000 * 60 * 60 * 24)) + 1);
    // days inside the range the person is NOT taking leave on (the 2nd and the 4th, not the 3rd): they are left out of the leave and of its days
    const skipList = [...new Set(String(body.skip_dates || '').split(',').map(x => x.trim()).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x) && x >= String(body.start_date).slice(0, 10) && x <= String(body.end_date).slice(0, 10)))];
    if (skipList.length >= diff) return jsonError('Pick at least one day', 422);
    const duration = skipList.length ? diff - skipList.length : (parseFloat(body.duration) || diff);
    
    const guid = randomUUID();
    const insertResult = await execute(
      `INSERT INTO leave_requests (guid, employee_id, leave_type, start_date, end_date, duration, skip_dates, reason, supporting_doc, status, applied_on) VALUES (?,?,?,?,?,?,?,?,?,'Pending',NOW())`,
      [guid, emp[0].id, body.leave_type, body.start_date, body.end_date, duration, skipList.join(',') || null, body.reason || '', docFile ? await saveLeaveDoc(docFile) : '']
    );
    const leaveId = insertResult.insertId;

    // Resolve the approval workflow - starts at the reporting manager if the
    // employee has one, otherwise skips straight to HR.
    const wfKey = await workflowKeyFor('leave', 'Leave', emp[0].id, { type: body.leave_type, days: duration });
    const { workflowId, startStep } = await initApproval(wfKey, emp[0].id);
    if (workflowId) {
      await execute('UPDATE leave_requests SET workflow_id=?, current_step=? WHERE id=?', [workflowId, startStep, leaveId]);
    }
    const firstStep = workflowId ? await getStep(workflowId, startStep) : null;
    const vars = {
      employee_name: emp[0].full_name || emp[0].emp_code, emp_code: emp[0].emp_code, request_type: body.leave_type,
      from_date: body.start_date, to_date: body.end_date, duration: duration, reason: body.reason || '-',
      message: String(body.mail_message || '').slice(0, 4000),
    };
    const mailSubject = String(body.mail_subject || '').trim().slice(0, 150) || undefined;

    if (firstStep && firstStep.approver_type === 'MANAGER') {
      // Route to the reporting manager only - HR does not see this yet.
      const manager = await managerOf(emp[0].id);
      if (manager) {
        createNotification(
          `Leave Approval Needed: ${body.leave_type}`,
          `${emp[0].full_name || emp[0].emp_code} applied for ${body.leave_type} (${body.start_date === body.end_date ? body.start_date : body.start_date + ' to ' + body.end_date}) and needs your approval.`,
          'leave_apply',
          leaveId ? String(leaveId) : null,
          false,
          String(manager.id)
        );
      }
    } else {
      // No manager in the chain (or workflow starts at HR): HR sees it in the app.
      createNotification(
        `Leave Request: ${body.leave_type}`,
        `${emp[0].full_name || emp[0].emp_code} applied for ${body.leave_type} (${body.start_date === body.end_date ? body.start_date : body.start_date + ' to ' + body.end_date})`,
        'leave_apply',
        leaveId ? String(leaveId) : null,
        true,
        null
      );
    }

    // the mails: HR is told (the address(es) HR set) and the employee gets a mail that says what they applied for; both from the HR mailbox of the requests
    void mailRequestApplied({ kind: 'leave', employeeEmail: user.email, vars, hrLink: `${appUrl()}/leave/manage`, toAdmin: firstStep?.approver_type === 'ADMIN' });

    return jsonSuccess({ success: true, message: 'Leave applied', mail_sent: await requestsMailReady() }, 201);
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const POST = withApiLog(POST_handler);

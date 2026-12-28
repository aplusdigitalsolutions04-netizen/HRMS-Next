// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, uuidv4, createNotification } from '@/lib/utils';
import { execute, query } from '@/lib/db';
import { initApproval, getStep } from '@/lib/approvalEngine';
import { workflowKeyFor } from '@/lib/approval-rules';
import { checkWfhRequest } from '@/lib/wfh';
import { mailRequestApplied, appUrl, requestsMailReady } from '@/lib/request-mail';

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user || user.type !== 'employee') return jsonError('Not authenticated as employee', 401);

    const body = await req.json();
    const chk = await checkWfhRequest(String(user.id), body);
    if (chk.error) return jsonError(chk.error, 422);
    const start_date = chk.start, end_date = chk.end, reason = chk.reason;


    // Initialize workflow (wfh)
    const wfDays = Math.max(1, Math.round((new Date(String(end_date).slice(0, 10)).getTime() - new Date(String(start_date).slice(0, 10)).getTime()) / 86400000) + 1);
    const wfKey = await workflowKeyFor('wfh', 'WFH', String(user.id), { days: wfDays });
    const { workflowId, startStep } = await initApproval(wfKey, String(user.id));
    const firstStep = workflowId ? await getStep(workflowId, startStep) : null;
    const requestId = uuidv4();

    await execute(
      'INSERT INTO wfh_requests (id, employee_id, start_date, end_date, reason, status, workflow_id, current_step, applied_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())',
      [requestId, user.id, start_date, end_date, reason, 'Pending', workflowId, startStep]
    );

    // Notify manager if any
    if (firstStep && firstStep.approver_type === 'MANAGER') {
      // Find the manager
      const managerRow = await query('SELECT manager_id FROM employees WHERE id=?', [user.id]);
      const managerId = managerRow[0]?.manager_id;
      if (managerId) {
        createNotification(
          `New WFH Request: ${user.name}`,
          `${user.name} has applied for WFH ${start_date === end_date ? 'on ' + start_date : 'from ' + start_date + ' to ' + end_date}.`,
          'wfh_apply',
          String(requestId),
          false,
          String(managerId)
        );
      }
    }
    // no reporting manager (also when the workflow has no step after the manager step): HR is told
    const noMgr = !(await query('SELECT manager_id FROM employees WHERE id=?', [user.id]))[0]?.manager_id;
    if (!workflowId || !firstStep || firstStep.approver_type !== 'MANAGER' || noMgr) {
       // Direct to HR if no manager
       createNotification(
        `New WFH Request (No Manager): ${user.name}`,
        firstStep?.approver_type === 'ADMIN' ? `${user.name} applied for WFH. It needs Admin approval.` : `${user.name} applied for WFH. It needs HR approval.`,
        'wfh_apply',
        String(requestId),
        true,
        null
      );
    }

    // the mails: HR is told (the address(es) HR set) and the employee gets a mail that says what they applied for; both from the HR mailbox of the requests
    const mailVars = { employee_name: user.name, emp_code: user.emp_code || '', request_type: 'Work From Home', from_date: String(start_date).slice(0, 10), to_date: String(end_date).slice(0, 10), reason };
    void mailRequestApplied({ kind: 'wfh', employeeEmail: user.email, vars: mailVars, hrLink: `${appUrl()}/wfh/manage`, toAdmin: firstStep?.approver_type === 'ADMIN' });

    return jsonSuccess({ message: 'WFH applied successfully', id: requestId, mail_sent: await requestsMailReady() });
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const POST = withApiLog(POST_handler);

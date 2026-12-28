// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, uuidv4, parsePagination, createNotification } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { reviewerMask } from '@/lib/reviewer';
import { initApproval, getStep, stepIndex, stepView, roleNameMap } from '@/lib/approvalEngine';
import { workflowKeyFor } from '@/lib/approval-rules';
import { correctionWindow } from '@/lib/attendance-rules';
import { getCorrectionTypes, infoOf, mailKindOf } from '@/lib/correction-types';
import { mailRequestApplied, requestsMailReady, managerOf, appUrl } from '@/lib/request-mail';

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;

// Attendance requests: "I forgot to punch" (missed punch) and "I came late" (late coming).
// Each goes to the reporting manager first, then to HR (HR directly when the employee has no manager).
//   employee  GET  -> own requests          POST -> raise a request
//   manager   GET ?team=1 -> requests of the direct reports that wait for the manager
//   HR        GET  -> everybody's requests (status / search / page)
// The tables are read one by one and put together here (not with JOINs), so a difference in the text rules (collation) between the tables of an
// older and a newer database can never make this page fail or show nothing.
const clean = (v: any) => String(v ?? '').trim();
const p2 = (n: number) => String(n).padStart(2, '0');
const dayOf = (v: any) => (v instanceof Date ? `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}` : clean(v).slice(0, 10));
const inList = (n: number) => Array(n).fill('?').join(',');
async function stepTypes() {
  const steps = await query<RowDataPacket[]>('SELECT workflow_id, step_order, approver_type FROM approval_workflow_steps');
  const m = new Map(steps.map(s => [`${clean(s.workflow_id)}:${Number(s.step_order)}`, s.approver_type]));
  return (r: any) => (r.workflow_id ? m.get(`${clean(r.workflow_id)}:${Number(r.current_step)}`) || null : null);
}
// What the attendance holds now for the days of these requests (so a request can show "recorded now -> asked")
async function currentOf(regs: any[]) {
  const dates = [...new Set(regs.map(r => dayOf(r.attendance_date)))], codes = [...new Set(regs.map(r => clean(r.emp_code)))];
  const cur = dates.length && codes.length
    ? await query<RowDataPacket[]>(`SELECT emp_code, attendance_date, in_time, out_time, status FROM attendance WHERE emp_code IN (${inList(codes.length)}) AND attendance_date IN (${inList(dates.length)})`, [...codes, ...dates])
    : [];
  const m = new Map(cur.map(a => [`${clean(a.emp_code)}|${dayOf(a.attendance_date)}`, a]));
  return (r: any) => { const a = m.get(`${clean(r.emp_code)}|${dayOf(r.attendance_date)}`); return { cur_in: a?.in_time ?? null, cur_out: a?.out_time ?? null, cur_status: a?.status ?? null }; };
}
async function typeInfoOf() {
  const types = await getCorrectionTypes(false);
  return (r: any) => infoOf(types, clean(r.request_type));
}
async function employeesByCode(codes: string[]) {
  const list = [...new Set(codes.map(clean).filter(Boolean))];
  const rows = list.length ? await query<RowDataPacket[]>(`SELECT id, emp_code, full_name, email_id, manager_id FROM employees WHERE emp_code IN (${inList(list.length)})`, list) : [];
  return new Map(rows.map(e => [clean(e.emp_code), e]));
}

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status') || '';
    const { page, perPage, offset } = parsePagination(searchParams, 20, 500);

    if (user.type === 'employee') {
      if (searchParams.get('team')) {
        const reports = await query<RowDataPacket[]>('SELECT emp_code, full_name FROM employees WHERE manager_id = ?', [user.id]);
        const codes = reports.map(r => clean(r.emp_code)).filter(Boolean);
        if (!codes.length) return jsonSuccess({ requests: [] });
        const name = new Map(reports.map(r => [clean(r.emp_code), r.full_name]));
        const stepOf = await stepTypes();
        const regs = await query<RowDataPacket[]>(`SELECT * FROM attendance_regularizations WHERE emp_code IN (${inList(codes.length)}) AND status = 'Pending' ORDER BY applied_on DESC`, codes);
        const mine = regs.filter(r => stepOf(r) === 'MANAGER');
        const curOf = await currentOf(mine); const tOf = await typeInfoOf();
        const rows = mine.map(r => ({
          id: r.id, emp_code: r.emp_code, employee_name: name.get(clean(r.emp_code)) || '', attendance_date: dayOf(r.attendance_date), in_time: r.in_time, out_time: r.out_time,
          request_type: r.request_type, reason: r.reason, status: r.status, applied_on: r.applied_on, ...curOf(r), ...tOf(r),
        }));
        return jsonSuccess({ requests: rows });
      }
      const stepOf = await stepTypes();
      const mask = await reviewerMask();
      const regs = await query<RowDataPacket[]>('SELECT * FROM attendance_regularizations WHERE emp_code = ? ORDER BY applied_on DESC LIMIT 100', [user.emp_code]);
      const ids = regs.map(r => clean(r.id));
      const acted = ids.length ? await query<RowDataPacket[]>(`SELECT DISTINCT request_id FROM approval_actions WHERE request_type = 'regularization' AND request_id IN (${inList(ids.length)})`, ids) : [];
      const hasAction = new Set(acted.map(a => clean(a.request_id)));
      const curOf = await currentOf(regs); const tOf = await typeInfoOf();
      const rows = regs.map(r => ({
        id: r.id, attendance_date: dayOf(r.attendance_date), in_time: r.in_time, out_time: r.out_time, request_type: r.request_type, reason: r.reason, status: r.status, applied_on: r.applied_on, ...curOf({ ...r, emp_code: user.emp_code }), ...tOf(r),
        reviewed_by: mask(r.reviewed_by), reviewed_on: r.reviewed_on, review_note: r.review_note, awaiting: stepOf(r),
        can_edit: !hasAction.has(clean(r.id)) && clean(r.status) === 'Pending' ? 1 : 0,
      }));
      return jsonSuccess({ requests: rows });
    }

    if (!(checkPermission(user, 'approve_regularization') || checkPermission(user, 'view_attendance'))) return jsonError('Insufficient permissions', 403);
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    const stepOf = await stepTypes();
    const regs = await query<RowDataPacket[]>('SELECT * FROM attendance_regularizations ORDER BY applied_on DESC LIMIT 3000');
    const emps = await employeesByCode(regs.map(r => r.emp_code));
    const mgrIds = [...new Set([...emps.values()].map(e => clean(e.manager_id)).filter(Boolean))];
    const mgrs = mgrIds.length ? await query<RowDataPacket[]>(`SELECT id, full_name FROM employees WHERE id IN (${inList(mgrIds.length)})`, mgrIds) : [];
    const mgrName = new Map(mgrs.map(m => [clean(m.id), m.full_name]));

    // ?month=YYYY-MM (the month the request is for) and ?emp_code= narrow the list; the counts of the tabs follow them
    const monthQ = clean(searchParams.get('month')), codeQ = clean(searchParams.get('emp_code'));
    const ymOf = (r: any) => dayOf(r.attendance_date).slice(0, 7);
    const scoped = regs.filter(r => (!monthQ || ymOf(r) === monthQ) && (!codeQ || clean(r.emp_code) === codeQ));
    const by: Record<string, number> = {};
    scoped.forEach(r => { const k = clean(r.status); by[k] = (by[k] || 0) + 1; });
    // what the month and employee pickers offer: every month / employee that has requests, with how many wait
    const mm = new Map<string, { n: number; pending: number }>(), pp = new Map<string, { name: string; n: number; pending: number }>();
    for (const r of regs) {
      const k = ymOf(r); const m = mm.get(k) || { n: 0, pending: 0 }; m.n++; if (clean(r.status) === 'Pending') m.pending++; mm.set(k, m);
      if (!monthQ || k === monthQ) { const c = clean(r.emp_code); const q = pp.get(c) || { name: emps.get(c)?.full_name || c, n: 0, pending: 0 }; q.n++; if (clean(r.status) === 'Pending') q.pending++; pp.set(c, q); }
    }
    const months = [...mm].filter(([k]) => /^\d{4}-\d{2}$/.test(k)).sort((x, y) => y[0].localeCompare(x[0])).map(([k, v]) => ({ ym: k, ...v }));
    const people = [...pp].sort((x, y) => x[1].name.localeCompare(y[1].name)).map(([code, v]) => ({ emp_code: code, ...v }));
    let list = scoped.filter(r => {
      if (status && clean(r.status) !== status) return false;
      if (search) { const e = emps.get(clean(r.emp_code)); if (!`${e?.full_name || ''} ${r.emp_code || ''}`.toLowerCase().includes(search)) return false; }
      return true;
    });
    list.sort((x, y) => (clean(y.status) === 'Pending' ? 1 : 0) - (clean(x.status) === 'Pending' ? 1 : 0) || new Date(y.applied_on).getTime() - new Date(x.applied_on).getTime());
    const total = list.length;
    const pageRows = list.slice(offset, offset + perPage);

    // what the attendance says for those days now
    const dates = [...new Set(pageRows.map(r => dayOf(r.attendance_date)))], codes = [...new Set(pageRows.map(r => clean(r.emp_code)))];
    const cur = dates.length && codes.length
      ? await query<RowDataPacket[]>(`SELECT emp_code, attendance_date, in_time, out_time, status FROM attendance WHERE emp_code IN (${inList(codes.length)}) AND attendance_date IN (${inList(dates.length)})`, [...codes, ...dates])
      : [];
    const curMap = new Map(cur.map(a => [`${clean(a.emp_code)}|${dayOf(a.attendance_date)}`, a]));
    const tOf = await typeInfoOf();
    const stepsBy = await stepIndex(), roleNames = await roleNameMap();
    const rows = pageRows.map(r => {
      const e = emps.get(clean(r.emp_code)); const a = curMap.get(`${clean(r.emp_code)}|${dayOf(r.attendance_date)}`);
      return {
        id: r.id, emp_code: r.emp_code, employee_name: e?.full_name || null, attendance_date: dayOf(r.attendance_date), in_time: r.in_time, out_time: r.out_time, request_type: r.request_type,
        reason: r.reason, status: r.status, applied_on: r.applied_on, reviewed_by: r.reviewed_by, reviewed_on: r.reviewed_on, review_note: r.review_note,
        awaiting: stepOf(r), ...(() => { const v = stepView(r.workflow_id ? stepsBy.get(`${clean(r.workflow_id)}:${Number(r.current_step)}`) || null : null, user, { hasManager: !!clean(e?.manager_id), requesterEmail: e?.email_id, roleNames, permission: 'approve_regularization' }); return { step_with: v.with, can_act: v.can_act, can_escalate: v.can_escalate }; })(), manager_name: e ? mgrName.get(clean(e.manager_id)) || null : null, cur_in: a?.in_time ?? null, cur_out: a?.out_time ?? null, cur_status: a?.status ?? null, ...tOf(r),
      };
    });
    return jsonSuccess({ requests: rows, total, page, per_page: perPage, counts: by, months, people });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'employee') return jsonError('Only an employee can raise this request', 403);

    const body = await req.json();
    const ctypes = await getCorrectionTypes(true);
    const asked = body.request_type === 'late_coming' ? 'Late coming' : body.request_type === 'missed_punch' ? 'Missed punch' : String(body.request_type || 'Missed punch');
    const ctype = ctypes.find(t => t.name === asked);
    if (!ctype) return jsonError('Pick the kind of correction', 422);
    const late = ctype.mode === 'single';
    const date = String(body.attendance_date || '');
    const inTime = String(body.in_time || '').trim();
    const outTime = String(body.out_time || '').trim();
    const reason = String(body.reason || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return jsonError('Pick the date', 422);
    if (late) {
      if (!HHMM.test(inTime)) return jsonError(`Enter the time (${ctype.time_label || 'time'}) as HH:MM`, 422);
    } else if (!HHMM.test(inTime) || !HHMM.test(outTime)) return jsonError('Enter both the in time and the out time (HH:MM)', 422);
    if (reason.length < 5) return jsonError('Please give a reason (at least a few words)', 422);

    const d = new Date(date + 'T00:00:00');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    if (isNaN(d.getTime()) || d > today) return jsonError('You cannot raise a request for a future date', 422);
    const win = await correctionWindow(date, user.emp_code);
    if (!win.open) return jsonError(win.message, 403);

    const type = ctype.name;
    const dup = await query<RowDataPacket[]>("SELECT id FROM attendance_regularizations WHERE emp_code = ? AND attendance_date = ? AND request_type = ? AND status = 'Pending'", [user.emp_code, date, type]);
    if (dup.length > 0) return jsonError('You already have a pending request of this kind for this date', 409);

    const id = uuidv4();
    await execute(
      'INSERT INTO attendance_regularizations (id, emp_code, attendance_date, in_time, out_time, request_type, reason, status, applied_on) VALUES (?,?,?,?,?,?,?,?,NOW())',
      [id, user.emp_code, date, inTime, late ? null : outTime, type, reason, 'Pending']
    );

    // Reporting manager first, then HR (same approval engine as leave and WFH).
    const wfKey = await workflowKeyFor('regularization', 'Attendance Request', String(user.id), { type });
    const { workflowId, startStep } = await initApproval(wfKey, String(user.id));
    if (workflowId) await execute('UPDATE attendance_regularizations SET workflow_id=?, current_step=? WHERE id=?', [workflowId, startStep, id]);
    const firstStep = workflowId ? await getStep(workflowId, startStep) : null;

    const who = (await query<RowDataPacket[]>('SELECT full_name FROM employees WHERE id = ?', [user.id]))[0]?.full_name || user.emp_code;
    const kind = mailKindOf(ctype.mode);
    const vars = { employee_name: who, emp_code: user.emp_code, request_type: type, time_label: late ? ctype.time_label : '', date, in_time: inTime, out_time: late ? '' : outTime, reason };
    const title = late ? `${type} request` : `${type === 'Missed punch' ? 'Attendance correction' : type} request`;
    const text = late ? `${who} sent a ${type.toLowerCase()} request for ${date} (${(ctype.time_label || 'time').toLowerCase()} ${inTime}): ${reason}` : `${who} asked to correct attendance for ${date} (${inTime} - ${outTime}).`;

    let sentTo = 'HR';
    if (firstStep && firstStep.approver_type === 'MANAGER') {
      const mgr = await managerOf(String(user.id));
      if (mgr) {
        sentTo = 'your reporting manager';
        createNotification(title, text + ' It needs your approval.', 'regularization', id, false, String(mgr.id));
      } else if (workflowId && (await getStep(workflowId, startStep + 1))) {
        // the reporting manager is set but cannot be found (removed): nobody is at the manager step, so the request goes straight to HR
        await execute('UPDATE attendance_regularizations SET current_step=? WHERE id=?', [startStep + 1, id]);
      }
    }
    if (sentTo === 'HR') {
      createNotification(title, text, 'regularization_request', id, true, null);
    }
    // the mails: HR is told and the employee gets a mail that says what they applied for (from the HR mailbox of the requests)
    void mailRequestApplied({ kind, employeeEmail: user.email, vars, hrLink: `${appUrl()}/attendance/corrections`, toAdmin: firstStep?.approver_type === 'ADMIN' });
    const mailSent = await requestsMailReady();
    return jsonSuccess({ id, message: `Request sent to ${sentTo}.`, mail_sent: mailSent }, 201);
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

// @ts-nocheck
import { getMailKinds } from './masters';
import { query, execute, sameText } from './db';
import { RowDataPacket } from 'mysql2';
import { sendEmail } from './email';
import { getStep } from './approvalEngine';
import { createNotification } from './utils';
import { titleCase } from './name-case';

// Emails for employee requests: leave, work from home, missed punch and late coming.
// The wording comes from an Email Template that HR picks in Settings > Request Mails (one per kind and
// step). With no template picked, a plain built-in mail is sent. Every mail carries the employee's reason.
//
// Flow of a request:  employee sends -> mail to the Reporting Manager (to HR when there is no manager)
//                     manager approves -> mail to HR  -> HR approves -> mail to the employee
//                     rejected at any step -> mail to the employee with the reason

// Starting values only; the live list of request types is the Request Types master (getMailKinds in masters.ts).
export const MAIL_KINDS: Record<string, string> = {
  leave: 'Leave',
  wfh: 'Work From Home',
  missed_punch: 'Missed punch',
  late_coming: 'Late coming',
};

export const MAIL_EVENTS: Record<string, string> = {
  submitted: 'Request sent - mail to the Reporting Manager (to HR if there is no manager)',
  to_hr: 'Manager approved - mail to HR',
  approved: 'Final approval - mail to the employee',
  rejected: 'Rejected - mail to the employee',
};

// Placeholders HR can use in a template (subject and body): {employee_name}, {reason}, ...
export const MAIL_VARIABLES: [string, string][] = [
  ['employee_name', 'Name of the employee'],
  ['emp_code', 'Employee code'],
  ['request_type', 'Leave type, Work From Home, Missed punch or Late coming'],
  ['leave_type', 'The leave type (Annual Leave, Sick Leave, ...) - leave mails'],
  ['from_date', 'First day (leave / WFH)'],
  ['to_date', 'Last day (leave / WFH)'],
  ['duration', 'Number of days (leave)'],
  ['date', 'The date of the request (missed punch / late coming)'],
  ['in_time', 'In time (missed punch) or the time you arrived (late coming)'],
  ['time_label', 'What the one time of a request is called (Arrived at, Left at ...)'],
  ['out_time', 'Out time (missed punch)'],
  ['reason', "The employee's reason"],
  ['message', "The employee's own message / letter (leave)"],
  ['manager_name', 'Reporting manager'],
  ['remarks', 'Note or rejection reason written by the approver'],
  ['status', 'Pending / Approved / Rejected'],
  ['review_link', 'Link to open the request'],
  ['company_name', 'Company name'],
];

// The short name of each step, used in the names of the starter templates
export const MAIL_EVENT_SHORT: Record<string, string> = { submitted: 'request sent', to_hr: 'manager approved', approved: 'approved', rejected: 'rejected' };

// The wording of the standard mail as a template: the same table and reading as the built-in mail, with {placeholders} in place of the
// employee's details. HR gets one for every request and step to start from; after that they are ordinary templates (Template Management).
export function starterTemplate(kind: string, event: string, kindName: string): { name: string; subject: string; body: string; variables: string[] } {
  const what = kindName || 'Request';
  const lower = what.toLowerCase();
  const subjects: Record<string, string> = {
    submitted: `${what} request awaiting your approval - {employee_name}`,
    to_hr: `${what} request approved by manager - {employee_name}`,
    approved: `${what} request approved`,
    rejected: `${what} request rejected`,
  };
  const heads: Record<string, [string, string]> = {
    submitted: [`${what} request awaiting your approval`, '#0f172a'],
    to_hr: [`${what} request awaiting HR approval`, '#0f172a'],
    approved: [`${what} request approved`, '#16a34a'],
    rejected: [`${what} request rejected`, '#dc2626'],
  };
  const intro: Record<string, string> = {
    submitted: `{employee_name} has sent a ${lower} request.`,
    to_hr: `The reporting manager has approved this request. It now needs HR approval.`,
    approved: `Dear {employee_name}, your ${lower} request has been approved.`,
    rejected: `Dear {employee_name}, your ${lower} request has been rejected.`,
  };
  const rowsOf = (ROWS[kind] || [['Employee', 'employee_name'], ['Reason', 'reason']]) as [string, string][];
  const cell = 'padding:8px 12px;border:1px solid #e2e8f0;';
  const rows = rowsOf.map(([label0, k]) => { const label = kind === 'late_coming' && k === 'in_time' ? '{time_label}' : label0; return `<tr><td style="${cell}color:#64748b;font-size:13px">${label}</td><td style="${cell}color:#0f172a;${k === 'reason' ? '' : 'font-weight:600'}">{${k}}</td></tr>`; }).join('');
  const note = event === 'rejected' ? `<tr><td style="${cell}color:#64748b;font-size:13px">Rejection reason</td><td style="${cell}color:#0f172a">{remarks}</td></tr>`
    : event === 'approved' ? `<tr><td style="${cell}color:#64748b;font-size:13px">Note</td><td style="${cell}color:#0f172a">{remarks}</td></tr>` : '';
  const button = (event === 'submitted' || event === 'to_hr') ? `<p style="margin-top:20px"><a href="{review_link}" style="display:inline-block;padding:10px 20px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Review request</a></p>` : '';
  const body = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px">
<h2 style="color:${heads[event][1]}">${heads[event][0]}</h2>
<p style="color:#475569">${intro[event]}</p>
<table style="width:100%;border-collapse:collapse;margin:16px 0">${rows}${note}</table>${button}
<p style="color:#64748b;font-size:13px;margin-top:24px">This is an automated message from {company_name}.</p></div>`;
  const used = [...new Set([...(body + subjects[event]).matchAll(/\{([a-z_]+)\}/g)].map(m => m[1]))];
  return { name: `${what} - ${MAIL_EVENT_SHORT[event] || event}`, subject: subjects[event], body, variables: used };
}

const MAP_KEY = 'request_mail_templates';

export async function getMailTemplateMap(): Promise<Record<string, string>> {
  try {
    const r = await query<RowDataPacket[]>('SELECT setting_value FROM system_settings WHERE setting_key = ?', [MAP_KEY]);
    const v = r[0]?.setting_value ? JSON.parse(r[0].setting_value) : {};
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}

export async function saveMailTemplateMap(map: Record<string, string>) {
  const value = JSON.stringify(map);
  const r = await query<RowDataPacket[]>('SELECT id FROM system_settings WHERE setting_key = ?', [MAP_KEY]);
  if (r.length > 0) await execute('UPDATE system_settings SET setting_value = ?, updated_on = NOW() WHERE setting_key = ?', [value, MAP_KEY]);
  else await execute('INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES (?,?,NOW())', [MAP_KEY, value]);
}

// A date as YYYY-MM-DD. MySQL DATE columns come back as Date objects at local midnight, so read the local
// parts (toISOString would shift the day back by the time-zone offset).
export const ymd = (d: any): string => {
  if (!d) return '';
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  const x = new Date(d);
  if (isNaN(x.getTime())) return String(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const esc = (v: any) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// A real address only: the placeholder logins made for imported staff are not mailboxes.
export const realEmail = (e?: string) => (e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !/placeholder\.local$/i.test(e) ? e : undefined);
// Several addresses may be typed in Cc / Bcc, separated by a comma, semicolon, space or new line.
// Returns the clean list, or the first address that is not valid.
export function parseAddressList(input: any): { list: string[]; bad?: string } {
  const parts = String(input || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  const list: string[] = [];
  for (const p of parts) {
    if (!/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(p)) return { list: [], bad: p };
    if (!list.some(x => x.toLowerCase() === p.toLowerCase())) list.push(p);
  }
  return { list: list.slice(0, 20) };
}
// two comma lists joined, without repeats and without anyone who is already in To
export function mergeAddresses(a: any, b: any, to?: any): string {
  const skip = new Set(String(to || '').toLowerCase().split(/[,;\s]+/).filter(Boolean));
  const out: string[] = [];
  for (const x of [...String(a || '').split(/[,;\s]+/), ...String(b || '').split(/[,;\s]+/)].map(v => v.trim()).filter(Boolean)) {
    if (skip.has(x.toLowerCase()) || out.some(y => y.toLowerCase() === x.toLowerCase())) continue;
    out.push(x);
  }
  return out.join(',');
}
export const appUrl = () => process.env.NEXT_PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}`;

// {name}, {{name}} or {NAME}: any brace count and case, like the other templates in the app.
function fill(text: string, vars: Record<string, string>, escapeValues: boolean) {
  return String(text || '').replace(/\{{1,2}\s*([a-z_]+)\s*\}{1,2}/gi, (m, k) => {
    const key = k.toLowerCase();
    if (key === 'time_label' && !vars.time_label) return 'Arrived at';   // older callers: the one time of a late-coming request
    if (!(key in vars)) return m;
    return key === 'review_link' || !escapeValues ? String(vars[key] ?? '') : esc(vars[key]);
  });
}

const ROWS: Record<string, [string, string][]> = {
  leave: [['Employee', 'employee_name'], ['Leave type', 'request_type'], ['From', 'from_date'], ['To', 'to_date'], ['Days', 'duration'], ['Reason', 'reason']],
  wfh: [['Employee', 'employee_name'], ['From', 'from_date'], ['To', 'to_date'], ['Reason', 'reason']],
  missed_punch: [['Employee', 'employee_name'], ['Date', 'date'], ['In time', 'in_time'], ['Out time', 'out_time'], ['Reason', 'reason']],
  late_coming: [['Employee', 'employee_name'], ['Date', 'date'], ['Arrived at', 'in_time'], ['Reason', 'reason']],
};

function defaultMail(kind: string, event: string, v: Record<string, string>, updated = false, what = 'Request') {
  const subjects: Record<string, string> = {
    submitted: `${what} request awaiting your approval - ${v.employee_name}`,
    to_hr: `${what} request approved by manager - ${v.employee_name}`,
    approved: `${what} request approved`,
    rejected: `${what} request rejected`,
    applied: `${what} request sent to HR`,
    approved_hr: `${what} request approved - ${v.employee_name}`,
    rejected_hr: `${what} request rejected - ${v.employee_name}`,
  };
  const heads: Record<string, [string, string]> = {
    submitted: [`${what} request awaiting your approval`, '#0f172a'],
    to_hr: [`${what} request awaiting HR approval`, '#0f172a'],
    approved: [`${what} request approved`, '#16a34a'],
    rejected: [`${what} request rejected`, '#dc2626'],
    applied: [`${what} request sent`, '#0f172a'],
    approved_hr: [`${what} request approved`, '#16a34a'],
    rejected_hr: [`${what} request rejected`, '#dc2626'],
  };
  const intro: Record<string, string> = {
    applied: `Dear ${esc(v.employee_name)}, you applied for ${esc(what.toLowerCase())}. HR has been told and you will get a mail when it is approved or rejected.`,
    approved_hr: `You approved the ${esc(what.toLowerCase())} request of ${esc(v.employee_name)}. The employee has been told by mail.`,
    rejected_hr: `You rejected the ${esc(what.toLowerCase())} request of ${esc(v.employee_name)}. The employee has been told by mail.`,
    submitted: `${esc(v.employee_name)} has sent a ${esc(what.toLowerCase())} request.`,
    to_hr: `The reporting manager${v.manager_name ? ' (' + esc(v.manager_name) + ')' : ''} has approved this request. It now needs HR approval.`,
    approved: `Dear ${esc(v.employee_name)}, your ${esc(what.toLowerCase())} request has been approved.`,
    rejected: `Dear ${esc(v.employee_name)}, your ${esc(what.toLowerCase())} request has been rejected.`,
  };
  // one day: a single "Date" row instead of From and To
  const oneDay = !!v.from_date && (!v.to_date || v.to_date === v.from_date);
  const rows = (ROWS[kind] || []).filter(([, k]) => v[k] && !(oneDay && k === 'to_date')).map(([l, k]) => [oneDay && k === 'from_date' ? 'Date' : (k === 'in_time' && v.time_label ? String(v.time_label) : l), k] as [string, string])
    .map(([label, k]) => `<tr><td style="padding:8px 12px;border:1px solid #e2e8f0;color:#64748b;font-size:13px">${label}</td><td style="padding:8px 12px;border:1px solid #e2e8f0;color:#0f172a;${k === 'reason' ? '' : 'font-weight:600'}">${esc(v[k])}</td></tr>`).join('');
  const remarks = v.remarks ? `<tr><td style="padding:8px 12px;border:1px solid #e2e8f0;color:#64748b;font-size:13px">${event === 'rejected' ? 'Rejection reason' : 'Note'}</td><td style="padding:8px 12px;border:1px solid #e2e8f0;color:#0f172a">${esc(v.remarks)}</td></tr>` : '';
  const message = v.message && (event === 'submitted' || event === 'applied')
    ? `<div style="margin:16px 0;padding:12px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;color:#334155;font-size:14px;line-height:1.6">${esc(v.message).replace(/\n/g, '<br>')}</div>` : '';
  const button = (event === 'submitted' || event === 'to_hr') && v.review_link
    ? `<p style="margin-top:20px"><a href="${v.review_link}" style="display:inline-block;padding:10px 20px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Review request</a></p>` : '';
  if (updated) { subjects[event] = 'Updated: ' + subjects[event]; heads[event][0] += ' (updated by the employee)'; }
  const html = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px">
    <h2 style="color:${heads[event][1]}">${heads[event][0]}</h2>
    <p style="color:#475569">${intro[event]}</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0">${rows}${remarks}</table>${message}${button}
    <p style="color:#64748b;font-size:13px;margin-top:24px">This is an automated message from ${esc(v.company_name || 'HRMS')}.</p></div>`;
  return { subject: subjects[event], html };
}

export interface RequestMailOptions {
  kind: 'leave' | 'wfh' | 'missed_punch' | 'late_coming';
  event: 'submitted' | 'to_hr' | 'approved' | 'rejected' | 'applied' | 'approved_hr' | 'rejected_hr';
  to: string;
  vars: Record<string, any>;
  cc?: string; bcc?: string;
  replyTo?: string; // the employee's own address, so a reply to a company-sent mail reaches them
  updated?: boolean; // the employee changed a request that is still waiting
  subject?: string; // the employee's own subject (only used for the first mail of a request)
  asUser?: { id: any; type: string; accountId?: string };
}

// Staff (employees, managers) send request mails only from their own connected email (My Mail). Without one, no mail is
// sent - the company/HR mail account is never used in their name. The request itself still reaches the manager and HR in
// the app (notifications). HR users may fall back to the company account, which is theirs.
export async function canSendAs(asUser?: { id: any; type: string }): Promise<boolean> {
  if (!asUser || asUser.type !== 'employee') return true;
  const r = await query<RowDataPacket[]>('SELECT id FROM user_email_accounts WHERE user_id = ? AND user_type = ? LIMIT 1', [asUser.id, asUser.type]);
  return r.length > 0;
}

// ---- the mailbox of the employee requests ----
// HR connects one email on My Mail and marks it "Use for employee requests". Every request mail (an employee applied, HR approved or
// rejected) is sent from it, so no employee has to connect a mailbox of their own. The mails to HR go to the addresses HR set in
// Settings > Communication (the HR admins' addresses until set).
const REQ_ACCOUNT = 'requests_mail_account_id', REQ_TO = 'requests_mail_to';
async function settingValue(key: string): Promise<string> {
  const r = await query<RowDataPacket[]>('SELECT setting_value FROM system_settings WHERE setting_key = ?', [key]).catch(() => []);
  return String(r[0]?.setting_value ?? '').trim();
}
export async function setSettingValue(key: string, value: string) {
  const r = await query<RowDataPacket[]>('SELECT id FROM system_settings WHERE setting_key = ?', [key]);
  if (r.length > 0) await execute('UPDATE system_settings SET setting_value = ?, updated_on = NOW() WHERE setting_key = ?', [value, key]);
  else await execute('INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES (?,?,NOW())', [key, value]);
}
export const REQUESTS_ACCOUNT_KEY = REQ_ACCOUNT;
export const REQUESTS_TO_KEY = REQ_TO;
export async function requestsSender(): Promise<{ id: any; type: string; accountId: string } | null> {
  const id = await settingValue(REQ_ACCOUNT);
  if (!id) return null;
  const r = (await query<RowDataPacket[]>('SELECT id, user_id, user_type FROM user_email_accounts WHERE id = ?', [id]).catch(() => []))[0];
  return r ? { id: r.user_id, type: r.user_type, accountId: String(r.id) } : null;
}
export const requestsMailReady = async () => !!(await requestsSender());

export async function sendRequestMail(o: RequestMailOptions): Promise<boolean> {
  try {
    if (!o.to) return false;
    // the mails of requests go only from the mailbox HR marked for them (My Mail > Use for employee requests). With none marked nothing is sent
    // (the request is still in the portal): the company mail account and the employees' own mailboxes are never used for it.
    const asUser = await requestsSender();
    if (!asUser) return false;
    const company = (await query<RowDataPacket[]>('SELECT company_name FROM company_settings LIMIT 1').catch(() => []))[0]?.company_name || 'HRMS';
    const vars: Record<string, string> = { ...Object.fromEntries(MAIL_VARIABLES.map(([k]) => [k, ''])), company_name: company, status: /^approved/.test(o.event) ? 'Approved' : /^rejected/.test(o.event) ? 'Rejected' : 'Pending' };
    for (const [k, val] of Object.entries(o.vars || {})) vars[k] = val === null || val === undefined ? '' : String(val);
    const kindName = (await getMailKinds(false))[o.kind] || MAIL_KINDS[o.kind] || 'Request';
    for (const k of ['employee_name', 'manager_name']) vars[k] = titleCase(vars[k]);
    if (!vars.request_type) vars.request_type = kindName;
    if (o.kind === 'leave' && !vars.leave_type) vars.leave_type = vars.request_type;

    let subject = '', html = '';
    const tplId = (await getMailTemplateMap())[`${o.kind}.${o.event}`];
    const tpl = tplId ? (await query<RowDataPacket[]>('SELECT subject, body, cc_emails, bcc_emails FROM email_templates WHERE id = ?', [tplId]).catch(() => []))[0] : null;
    if (tpl && (tpl.body || tpl.subject)) {
      let body = fill(tpl.body || '', vars, true);
      if (!/<[a-z][\s\S]*>/i.test(body)) body = esc(body).replace(/\n/g, '<br>'); // plain-text template
      if (vars.message && (o.event === 'submitted' || o.event === 'applied') && !/\{{1,2}\s*message\s*\}{1,2}/i.test(tpl.body || '')) {
        body += `<div>${esc(vars.message).replace(/\n/g, '<br>')}</div>`;
      }
      if (vars.review_link && !/\{{1,2}\s*review_link/i.test(tpl.body || '') && (o.event === 'submitted' || o.event === 'to_hr')) {
        body += `<p><a href="${vars.review_link}">Open the request</a></p>`;
      }
      subject = fill(tpl.subject || '', vars, false) || defaultMail(o.kind, o.event, vars, false, kindName).subject;
      if (o.updated) subject = 'Updated: ' + subject;
      html = body;
    } else {
      ({ subject, html } = defaultMail(o.kind, o.event, vars, !!o.updated, kindName));
    }
    if (o.subject && o.event === 'submitted' && !o.updated) subject = o.subject;
    // the people a template always copies (set on the template) are added to the Cc / Bcc of the mail
    const mergedCc = mergeAddresses(o.cc, tpl?.cc_emails, o.to), mergedBcc = mergeAddresses(o.bcc, tpl?.bcc_emails, o.to);
    return await sendEmail(o.to, subject, html, { cc: mergedCc || undefined, bcc: mergedBcc || undefined, replyTo: o.replyTo || undefined, asUser });
  } catch (e: any) {
    console.error('[request-mail] failed:', e?.message || e);
    return false;
  }
}

// Who gets the "needs HR" mails: the address(es) set for request mails, else the people with an HR role.
export async function hrRecipients(excludeEmail?: string): Promise<{ to: string; bcc: string }> {
  // the address(es) HR set for the request mails (Settings > Communication); the HR admins' own addresses until set
  const set = parseAddressList(await settingValue(REQ_TO));
  if (set.list.length) return { to: set.list.join(','), bcc: '' };
  return { to: await defaultHrAddresses(excludeEmail), bcc: '' };
}

// Where the request mails go while no address is set.
export async function defaultHrAddresses(excludeEmail?: string): Promise<string> {
  // the Admin is not HR: a request reaches the Admin only when an Approval Rule has an Admin step (adminRecipients)
  const rows = await query<RowDataPacket[]>(
    `SELECT h.email, h.role, r.access_level FROM hr_admins h LEFT JOIN system_roles r ON ${sameText('r.id', 'h.role')}
     WHERE h.email IS NOT NULL AND h.is_active = 1 AND h.role <> 'ADMIN'`);
  // the people of an HR role; where there is none, the other staff logins; with nobody but the Admin, the Admin (so a request is not lost)
  const hrRole = rows.filter(r => r.access_level === 'HR' || r.role === 'HR');
  const pick = hrRole.length ? hrRole : rows;
  if (!pick.length) return (await adminRecipients()).to;
  const to = [...new Set(pick.map(r => r.email))].filter(e => e && e !== excludeEmail);
  return to.join(',');
}

// the Admin account(s): the mail of a request that waits for the company head goes to them, not to the HR addresses
export async function adminRecipients(): Promise<{ to: string; bcc: string }> {
  const a = await query<RowDataPacket[]>("SELECT DISTINCT email FROM hr_admins WHERE role = 'ADMIN' AND email IS NOT NULL AND is_active = 1");
  return { to: a.map(r => r.email).filter(Boolean).join(','), bcc: '' };
}

export async function managerOf(employeeId: string): Promise<{ id: string; email_id: string; full_name: string } | null> {
  const r = await query<RowDataPacket[]>('SELECT m.id, m.email_id, m.full_name FROM employees e JOIN employees m ON e.manager_id = m.id WHERE e.id = ?', [employeeId]);
  return (r[0] as any) || null;
}

// An employee may change or withdraw a request until the first person (manager, or HR when there is no
// manager) has acted on it.
export async function requestHasActions(requestType: string, id: string | number): Promise<boolean> {
  const r = await query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM approval_actions WHERE request_type = ? AND request_id = ?', [requestType, String(id)]);
  return Number(r[0]?.n) > 0;
}

// Tell whoever the request is waiting for (manager or HR) that the employee changed it: mail + notification.
export async function mailApproverOfUpdate(o: {
  kind: RequestMailOptions['kind']; workflowId?: string | null; currentStep?: number | null; employeeId: string;
  vars: Record<string, any>; category: string; refId: string; title: string; text: string;
  hrLink: string; managerLink: string; asUser?: { id: any; type: string };
}) {
  try {
    const step = o.workflowId && o.currentStep ? await getStep(o.workflowId, o.currentStep) : null;
    const mgr = step && step.approver_type === 'MANAGER' ? await managerOf(o.employeeId) : null;
    if (mgr) {
      sendRequestMail({ kind: o.kind, event: 'submitted', to: mgr.email_id, updated: true, vars: { ...o.vars, manager_name: mgr.full_name, review_link: o.managerLink }, asUser: o.asUser });
      createNotification(o.title, o.text, o.category, o.refId, false, String(mgr.id));
    } else {
      const hr = await hrRecipients();
      if (hr.to) sendRequestMail({ kind: o.kind, event: 'submitted', to: hr.to, bcc: hr.bcc || undefined, updated: true, vars: { ...o.vars, review_link: o.hrLink }, asUser: o.asUser });
      createNotification(o.title, o.text, o.category, o.refId, true, null);
    }
  } catch (e: any) { console.error('[request-mail] update notice failed:', e?.message || e); }
}


// ---- the mails of a request, both ways ----
// An employee applied: HR gets the mail (with the link to the request), and the employee gets a mail saying what they applied for.
// The employee's address is the one they log in with. Nothing here needs the employee to connect a mailbox.
// The mail the employee would have written: the request in a few lines, shown under the table of the details.
async function requestLetter(kind: string, v: Record<string, any>): Promise<string> {
  const who = titleCase(v.employee_name);
  const emp = v.emp_code ? (await query<RowDataPacket[]>('SELECT designation FROM employees WHERE emp_code = ? LIMIT 1', [v.emp_code]).catch(() => []))[0] : null;
  const range = v.to_date && v.to_date !== v.from_date ? `from ${v.from_date} to ${v.to_date}` : `on ${v.from_date}`;
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  const days = v.from_date && v.to_date ? Math.round((Date.parse(v.to_date) - Date.parse(v.from_date)) / 86400000) + 1 : 1;
  const tail = ['', 'Thanking you,', who, [titleCase(emp?.designation), v.emp_code].filter(Boolean).join(' | '), `Date: ${ymd(new Date())}`];
  let lines: string[];
  if (kind === 'leave') lines = ['Dear Sir/Madam,', '', `I would like to request ${v.request_type || 'leave'} ${range}${days > 0 ? ` (total ${v.duration || days} day${Number(v.duration || days) > 1 ? 's' : ''})` : ''}.`, `Reason: ${v.reason || ''}`, '', 'I will hand over my pending work and stay reachable for anything urgent.', 'Kindly approve my leave request.'];
  else if (kind === 'wfh') lines = ['Dear Sir/Madam,', '', `I would like to request Work From Home ${range} (total ${days} day${days > 1 ? 's' : ''}).`, `Reason: ${v.reason || ''}`, '', 'I will stay available on phone, email and chat during working hours and complete my work as usual.', 'Kindly approve my request.'];
  else if (kind === 'late_coming') lines = ['Dear Sir/Madam,', '', v.request_type && v.request_type !== 'Late coming' ? `This is about ${v.request_type} on ${v.date}${v.in_time ? ` (${String(v.time_label || 'time').toLowerCase()} ${v.in_time})` : ''}.` : `I came late on ${v.date}${v.in_time ? ` (arrived at ${v.in_time})` : ''}.`, `Reason: ${v.reason || ''}`, '', 'Kindly consider my request.'];
  else lines = ['Dear Sir/Madam,', '', `Please correct my attendance for ${v.date}${v.in_time || v.out_time ? ` (in ${v.in_time || '-'}, out ${v.out_time || '-'})` : ''}.`, `Reason: ${v.reason || ''}`, '', 'Kindly approve my request.'];
  return [...lines, ...tail].join('\n');
}

export async function mailRequestApplied(o: { kind: RequestMailOptions['kind']; employeeEmail?: string; vars: Record<string, any>; hrLink: string; toAdmin?: boolean }) {
  try {
    if (!o.vars.message) o.vars = { ...o.vars, message: await requestLetter(o.kind, o.vars) };
    const hr = o.toAdmin ? await adminRecipients() : await hrRecipients();
    if (hr.to) await sendRequestMail({ kind: o.kind, event: 'submitted', to: hr.to, bcc: hr.bcc || undefined, replyTo: realEmail(o.employeeEmail), vars: { ...o.vars, review_link: o.hrLink } });
    const emp = realEmail(o.employeeEmail);
    if (emp) await sendRequestMail({ kind: o.kind, event: 'applied', to: emp, vars: o.vars });
  } catch (e: any) { console.error('[request-mail] applied mails failed:', e?.message || e); }
}

// HR approved or rejected: the employee gets the usual mail, and HR gets one that says it was done.
export async function mailRequestDecision(o: { kind: RequestMailOptions['kind']; event: 'approved' | 'rejected'; employeeEmail?: string; vars: Record<string, any> }) {
  try {
    const emp = realEmail(o.employeeEmail);
    if (emp) await sendRequestMail({ kind: o.kind, event: o.event, to: emp, vars: o.vars });
    const hr = await hrRecipients();
    if (hr.to) await sendRequestMail({ kind: o.kind, event: (o.event + '_hr') as any, to: hr.to, bcc: hr.bcc || undefined, vars: o.vars });
  } catch (e: any) { console.error('[request-mail] decision mails failed:', e?.message || e); }
}

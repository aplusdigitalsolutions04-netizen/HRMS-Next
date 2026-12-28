// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { hashPassword, generateTempPassword } from '@/lib/auth';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, now, uuidv4 } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { companiesFor } from '@/lib/company';
import { auditFrom } from '@/lib/audit';
import { getLeaveYearStart, fyOf, ensureOpeningTable } from '@/lib/leave-year';
import { randomUUID } from 'crypto';

// Employee transfer: an employee leaves one company and joins another, as ONE action.
//   GET  ?employee_id=            -> what the form needs: the other companies, a free Employee ID, the requests still waiting
//   POST { employee_id, to_company_id, new_emp_code, last_working_day, joining_date, designation?, el_to_carry?, note? }
// Who: the Admin, or a login with the permission Transfer Employees (and access to both companies).
// What goes along is chosen for each transfer: the basic details always; education, bank, documents, photo, official contacts and the login on request.
// In the company he leaves, the record is closed with an exit (Transfer to another company): it stays there with all its history.
// In the new company a new record is made from the same profile (same login, same details and documents), with the new Employee ID.
// The two records are linked in the HR remarks. The Casual Leave starts afresh; the Earned Leave to carry is typed by HR.
const ALL = '/*all-companies*/ ';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function guard(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) throw jsonError('Not authenticated', 401);
  if (user.type !== 'admin' || !checkPermission(user, 'transfer_employee')) throw jsonError('Insufficient permissions', 403);
  return user;
}
const nextCode = async () => {
  const r = await query<RowDataPacket[]>(`${ALL}SELECT MAX(CAST(emp_code AS UNSIGNED)) AS m FROM employees WHERE emp_code REGEXP '^[0-9]+$'`);
  return String((Number(r[0]?.m) || 0) + 1).padStart(4, '0');
};
const loadEmp = async (id: string) => (await query<RowDataPacket[]>(`${ALL}SELECT * FROM employees WHERE id = ? AND is_deleted = 0`, [id]))[0];
const pending = async (e: any) => {
  const n = async (sql: string, p: any[]) => Number((await query<RowDataPacket[]>(`${ALL}${sql}`, p).catch(() => [{ n: 0 }]))[0]?.n) || 0;
  return (await n("SELECT COUNT(*) AS n FROM leave_requests WHERE employee_id = ? AND LOWER(status) = 'pending'", [e.id]))
    + (await n("SELECT COUNT(*) AS n FROM wfh_requests WHERE employee_id = ? AND LOWER(status) = 'pending'", [e.id]))
    + (await n("SELECT COUNT(*) AS n FROM attendance_regularizations WHERE emp_code = ? AND LOWER(status) = 'pending'", [e.emp_code]));
};

async function GET_handler(req: NextRequest) {
  try {
    const user = await guard(req);
    const e = await loadEmp(new URL(req.url).searchParams.get('employee_id') || '');
    if (!e) return jsonError('Employee not found', 404);
    const mine = await companiesFor(user);
    if (!mine.some(c => c.id === e.company_id)) return jsonError('You do not work in the company of this employee', 403);
    const cos = mine.filter(c => c.id !== e.company_id && c.is_active !== 0);
    return jsonSuccess({
      employee: { id: e.id, emp_code: e.emp_code, full_name: e.full_name, status: e.status, designation: e.designation, company_id: e.company_id },
      companies: cos.map(c => ({ id: c.id, name: c.name })), suggested_emp_code: await nextCode(), pending_requests: await pending(e),
    });
  } catch (x: any) { return x instanceof Response ? x : jsonError(x, 500); }
}

// the details that go along: BASIC always, the others when HR ticks them
const BASIC = ['email_id', 'full_name', 'father_spouse_name', 'dob', 'present_address', 'permanent_address', 'mobile_no', 'alternate_mobile_no', 'location'];
const GROUPS: Record<string, string[]> = {
  education: ['college_name', 'course_name', 'specialization', 'course_duration', 'cgpa', 'previous_company'],
  bank: ['bank_name', 'account_number', 'pan', 'uan', 'pay_mode'],
  documents: ['identity_proof', 'resume_path', 'marksheet10', 'marksheet12', 'ug_document', 'pg_document', 'offer_letter', 'address_proof', 'appointment_letter', 'internship_certificate', 'bank_document', 'additional_documents', 'document_sources', 'required_documents'],
  photo: ['photograph', 'profile_photo'],
  official: ['official_email', 'official_no', 'official_gmail'],
};

async function POST_handler(req: NextRequest) {
  try {
    const user = await guard(req);
    const b = await req.json();
    const e = await loadEmp(String(b.employee_id || ''));
    if (!e) return jsonError('Employee not found', 404);
    if (['dropped', 'rejected', 'pending'].includes(String(e.status).toLowerCase())) return jsonError('Only an active employee can be transferred', 422);
    const to = (await companiesFor(user)).find(c => c.id === String(b.to_company_id || '') && c.is_active !== 0);
    if (!to) return jsonError('Pick the company the employee goes to', 422);
    if (to.id === e.company_id) return jsonError('The employee is already in that company', 422);
    const lwd = String(b.last_working_day || ''), joinDay = String(b.joining_date || '');
    if (!DATE.test(lwd) || !DATE.test(joinDay)) return jsonError('Pick the last working day and the joining date', 422);
    if (joinDay < lwd) return jsonError('The joining date cannot be before the last working day', 422);
    const mineCos = await companiesFor(user);
    if (!mineCos.some(c => c.id === e.company_id)) return jsonError('You do not work in the company of this employee', 403);
    const code = String(b.new_emp_code || '').trim();
    const empCode2 = String(b.new_employee_code || '').trim().slice(0, 50);
    const include = new Set(Array.isArray(b.include) ? b.include.map(String) : []);
    if (!code || code.length > 50) return jsonError('Type the new Employee ID', 422);
    if ((await query<RowDataPacket[]>(`${ALL}SELECT id FROM employees WHERE emp_code = ?`, [code])).length) return jsonError('Employee ID already exists', 409);
    const el = Number(b.el_to_carry || 0);
    if (!Number.isFinite(el) || el < 0 || el > 366) return jsonError('Earned Leave to carry must be from 0 to 366', 422);
    const waiting = await pending(e);
    if (waiting > 0) return jsonError(`${waiting} leave, WFH or correction request(s) of this employee are still waiting. Decide them first.`, 409);
    const fromCo = (await query<RowDataPacket[]>('SELECT name FROM companies WHERE id = ?', [e.company_id]))[0]?.name || '';
    const note = String(b.note || '').trim().slice(0, 300);
    const t = now();

    // 1 the new record (made first: if it fails nothing has changed in the old company)
    const newId = uuidv4();
    const copy = [...BASIC, ...Object.keys(GROUPS).filter(k => include.has(k)).flatMap(k => GROUPS[k]), 'designation'];
    const keepLogin = include.has('login');
    const tempPlain = keepLogin ? '' : generateTempPassword();
    const fields = ['id', 'emp_code', 'employee_code', 'status', 'created_on', 'date_of_joining', 'company_id', 'must_change_password', 'password', 'hr_remarks', ...copy];
    const vals = [newId, code, empCode2 || null, 'active', t, joinDay, to.id, keepLogin ? 0 : 1, keepLogin ? e.password : hashPassword(tempPlain),
      `Transferred from ${fromCo} (Employee ID ${e.emp_code}), last working day there ${lwd}.${note ? ' ' + note : ''}`,
      ...copy.map(c => (c === 'designation' && String(b.designation || '').trim()) ? String(b.designation).trim() : (e[c] ?? null))];
    // the email is unique in the whole system: the old record gives it up first
    const freed = `transferred.${e.emp_code}.${e.email_id}`.slice(0, 150);
    await execute(`${ALL}UPDATE employees SET email_id = ? WHERE id = ?`, [freed, e.id]);
    try {
      await execute(`INSERT INTO employees (${fields.join(',')}) VALUES (${fields.map(() => '?').join(',')})`, vals);
    } catch (x: any) {
      await execute(`${ALL}UPDATE employees SET email_id = ? WHERE id = ?`, [e.email_id, e.id]);
      throw x;
    }
    // 2 the old record: closed with an exit, kept in its company
    await execute(`${ALL}UPDATE employees SET status = 'dropped', exit_date = ?, hr_remarks = ? WHERE id = ?`,
      [lwd, `Transferred to ${to.name} (Employee ID ${code}) on ${joinDay}. Email there: ${e.email_id}.${note ? ' ' + note : ''}`, e.id]);
    await execute(`${ALL}INSERT INTO employee_exits (guid, employee_id, emp_code, resignation_date, last_working_day, notice_days, reason, status, remarks, created_by, completed_on) VALUES (?,?,?,?,?,?,?,?,?,?,NOW())`,
      [randomUUID(), e.id, e.emp_code, lwd, lwd, 0, 'Transfer to another company', 'Completed', `Joined ${to.name} as ${code}`, user.email || String(user.id)]);
    // 3 the Earned Leave carried
    if (el > 0) {
      await ensureOpeningTable();
      const d = new Date(joinDay + 'T00:00:00');
      const fy = fyOf(d.getFullYear(), d.getMonth() + 1, await getLeaveYearStart());
      await execute(`${ALL}INSERT INTO leave_opening_balances (emp_code, fy, cl_used, el_balance, note, updated_by) VALUES (?,?,0,?,?,?) ON DUPLICATE KEY UPDATE el_balance = VALUES(el_balance), note = VALUES(note)`,
        [code, fy, el, `Earned Leave carried from ${fromCo}`, user.email || String(user.id)]);
    }
    await auditFrom(user, 'employee_transferred', 'employee', String(e.id), { from_company: e.company_id, to_company: to.id, old_code: e.emp_code, new_code: code, new_id: newId, lwd, joining_date: joinDay, el_carried: el });
    return jsonSuccess({ message: `${e.full_name} now works in ${to.name} as ${code}.`, new_id: newId, new_emp_code: code, temp_password: keepLogin ? null : tempPlain });
  } catch (x: any) { return x instanceof Response ? x : jsonError(x, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

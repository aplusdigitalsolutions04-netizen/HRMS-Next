// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { validatePassword } from '@/lib/password-policy';
import { encryptSecret } from '@/lib/mailbox';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { hashPassword } from '@/lib/auth';
import { execute, query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { saveEmployeeDocument } from '@/lib/googleDrive';
import { auditFrom } from '@/lib/audit';
import { renameEmployeeCode } from '@/lib/employee-code';

const allowedFields = ['emp_code', 'employee_code', 'full_name', 'email_id', 'mobile_no', 'father_spouse_name', 'dob', 'present_address',
  'permanent_address', 'college_name', 'course_name', 'specialization', 'course_duration', 'cgpa',
  'alternate_mobile_no', 'official_email', 'official_gmail', 'official_no', 'previous_company', 'designation', 'status', 'profile_photo',
  'bank_name', 'account_number', 'pan', 'location', 'date_of_joining', 'uan', 'document_sources', 'manager_id', 'pay_mode', 'approval_group', 'company_id'];

const docColumns = ['identity_proof', 'address_proof', 'resume_path', 'ug_document', 'marksheet10', 'marksheet12',
  'offer_letter', 'pg_document', 'appointment_letter', 'internship_certificate', 'photograph', 'bank_document'];

async function PUT_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'edit_employee')) return jsonError('Insufficient permissions', 403);
    const { id } = await params;

    const ct = req.headers.get('content-type') || '';
    const isMultipart = ct.includes('multipart/form-data');
    const body: Record<string, any> = {};
    const fileMap: Record<string, File> = {};
    let additionalFiles: File[] = [];

    if (isMultipart) {
      const fd = await req.formData();
      for (const [key, val] of fd.entries()) {
        if (val instanceof File) {
          if (key === 'additional_documents_new') additionalFiles.push(val);
          else if (docColumns.includes(key)) fileMap[key] = val;
        } else {
          body[key] = val;
        }
      }
    } else {
      Object.assign(body, await req.json());
    }

    if (body.manager_id === id) return jsonError('An employee cannot be their own reporting manager', 422);

    // moving a person to another company is the Admin's call (it changes who sees them and which rules, holidays and settings apply)
    if (body.company_id !== undefined) {
      if (user.role !== 'ADMIN') delete body.company_id;
      else if (!String(body.company_id || '').trim() || (await query<RowDataPacket[]>('SELECT id FROM companies WHERE id = ? AND is_active = 1', [String(body.company_id)])).length === 0) return jsonError('Please choose an active company', 422);
    }
    // the approval group (which Approval Rules apply to this person's requests) is the Admin's to set: otherwise anyone could free their own requests from approval
    if (body.approval_group !== undefined) {
      if (user.role !== 'ADMIN') delete body.approval_group;
      else {
        const g = String(body.approval_group || '').trim();
        if (g && (await query<RowDataPacket[]>('SELECT id FROM system_roles WHERE id = ?', [g])).length === 0) return jsonError('That role does not exist', 422);
        body.approval_group = g || null;
      }
    }

    // A changed Employee ID is carried through every table first (before any document is saved under the new ID).
    if (body.emp_code !== undefined) {
      const cur = (await query<RowDataPacket[]>('SELECT emp_code FROM employees WHERE id = ?', [id]))[0];
      if (!cur) return jsonError('Employee not found', 404);
      const newCode = String(body.emp_code).trim();
      if (newCode !== cur.emp_code) {
        const r = await renameEmployeeCode(cur.emp_code, newCode);
        if (!r.ok) return jsonError(r.error || 'Could not change the Employee ID', r.error === 'Employee ID already exists' ? 409 : 422);
        await auditFrom(user, 'employee_code_changed', 'employee', id, { from: cur.emp_code, to: newCode, tables: r.tables });
      }
      body.emp_code = newCode;
    }

    const dateFields = new Set(['dob', 'date_of_joining']);
    const sets: string[] = [];
    const vals: any[] = [];
    for (const f of allowedFields) {
      if (body[f] !== undefined) {
        let v = body[f];
        if ((f === 'manager_id' || f === 'approval_group') && !v) v = null;
        else if (dateFields.has(f) && v === '') v = null;
        sets.push(`\`${f}\` = ?`); vals.push(v);
      }
    }
    if (body.password) {
      const pwErr = await validatePassword(body.password, body.email_id);
      if (pwErr) return jsonError(pwErr, 422);
      sets.push('password = ?'); vals.push(hashPassword(body.password));
    }

    if (Object.keys(fileMap).length > 0 || additionalFiles.length > 0) {
      const existing = await query<RowDataPacket[]>('SELECT emp_code, full_name, additional_documents FROM employees WHERE id = ?', [id]);
      if (existing.length === 0) return jsonError('Employee not found', 404);
      const empCode = body.emp_code || existing[0].emp_code;
      const fullName = body.full_name || existing[0].full_name;

      const fileCols = Object.keys(fileMap);
      const savedPaths = await Promise.all(fileCols.map(col => saveEmployeeDocument(empCode, fullName, fileMap[col])));
      fileCols.forEach((col, i) => { sets.push(`\`${col}\` = ?`); vals.push(savedPaths[i]); });

      if (additionalFiles.length > 0) {
        let current: string[] = [];
        try { current = JSON.parse(existing[0].additional_documents || '[]'); } catch { current = []; }
        const newPaths = await Promise.all(additionalFiles.map(file => saveEmployeeDocument(empCode, fullName, file)));
        sets.push('`additional_documents` = ?'); vals.push(JSON.stringify([...current, ...newPaths]));
      }
    }

    if (sets.length === 0) return jsonError('No fields to update', 400);

    // what it was before - used for the audit trail and to stamp the exit date when someone is dropped
    const before = (await query<RowDataPacket[]>('SELECT * FROM employees WHERE id = ?', [id]))[0];
    if (body.status !== undefined && before) {
      if (body.status === 'dropped' && before.status !== 'dropped') sets.push('exit_date = CURDATE()');
      else if (body.status !== 'dropped' && before.status === 'dropped') sets.push('exit_date = NULL');
    }
    vals.push(id);
    await execute(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, vals);
    if (before) {
      const changed: Record<string, any> = {};
      for (const f of allowedFields) {
        if (body[f] === undefined || f === 'profile_photo' || f === 'document_sources') continue;
        const was = before[f] instanceof Date ? before[f].toISOString().slice(0, 10) : (before[f] ?? '');
        const now = String(body[f] ?? '');
        if (String(was) !== now && !((f === 'manager_id' || f === 'approval_group') && !was && !now)) changed[f] = { from: was === '' ? null : was, to: now === '' ? null : now };
      }
      if (body.password && body.password.length >= 6) changed.password = 'changed';
      if (Object.keys(changed).length > 0) await auditFrom(user, body.status !== undefined && changed.status ? 'employee_status_changed' : 'employee_updated', 'employee', id, { emp_code: before.emp_code, name: before.full_name, changes: changed });
    }
    if (body.password) {
      // kept encrypted, so HR can see it in Employee Credentials
      await execute('UPDATE employee_credentials SET password = ? WHERE employee_id = ? ORDER BY created_at DESC LIMIT 1', [encryptSecret(body.password), id]).catch(() => {});
    }
    return jsonSuccess({ message: 'Employee updated' });
  } catch (e: any) {
    if (e.code === 'ER_DUP_ENTRY' && String(e.sqlMessage || '').includes('emp_code')) {
      return jsonError('Employee ID already exists', 409);
    }
    return jsonError(e, 500);
  }
}

export const PUT = withApiLog(PUT_handler);

// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { encryptSecret } from '@/lib/mailbox';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, uuidv4, now } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { hashPassword, generateTempPassword } from '@/lib/auth';
import { fillEmployeeTemplate, buildCompanyLogoEmail } from '@/lib/emailTemplates';
import { sendDraftById } from '@/lib/draft-send';
import { cleanRequiredDocs, requiredDocsHtml } from '@/lib/documents';
import { auditFrom } from '@/lib/audit';

// Editable from Settings -> Template Management (the row seeded with this
// exact name via scratchpad/seed_invite_template.sql). No hardcoded fallback -
// if this row is missing, the invite is refused until HR creates it there.
const INVITE_TEMPLATE_NAME = 'Employee Invite';

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'edit_employee')) return jsonError('Insufficient permissions', 403);

    const body = await req.json();
    const fullName = (body.full_name || '').trim();
    // HR gives the Gmail (personal) email, the webmail (official) email, or both. The login is the Gmail when there is one, else the webmail.
    // One spelling of an email, so 'Name@x.com' and 'name@x.com' cannot become two employees.
    const personalEmail = (body.email_id || '').trim().toLowerCase();
    const officialEmail = (body.official_email || '').trim().toLowerCase();
    const emailId = personalEmail || officialEmail;
    const empCode = (body.emp_code || '').trim();
    if (!fullName || !emailId || !empCode) {
      return jsonError('Name, employee ID and at least one email (Gmail or webmail) are required', 422);
    }
    for (const x of [personalEmail, officialEmail]) if (x && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) return jsonError(`"${x}" is not a valid email address`, 422);

    const existing = await query<RowDataPacket[]>(
      'SELECT id, is_deleted FROM employees WHERE LOWER(TRIM(email_id)) IN (?, ?) OR LOWER(TRIM(COALESCE(official_email, \'\'))) IN (?, ?) OR emp_code = ?',
      [emailId, officialEmail || emailId, emailId, officialEmail || emailId, empCode]);
    if (existing.length > 0) {
      if (existing[0].is_deleted) {
        return jsonError('This email/employee ID belongs to a deleted employee whose identity was kept locked. Restore that employee first, or delete them again choosing to free it up for reuse.', 409);
      }
      return jsonError('An employee with this email or employee ID already exists', 409);
    }

    const tmplRows = await query<RowDataPacket[]>('SELECT subject, body FROM email_templates WHERE name = ? LIMIT 1', [INVITE_TEMPLATE_NAME]);
    if (tmplRows.length === 0) {
      return jsonError(`No "${INVITE_TEMPLATE_NAME}" email template found. Create it in Settings -> Email Templates before inviting employees.`, 422);
    }

    const requiredDocs = cleanRequiredDocs(body.required_documents);
    // preview: the mail as it will be sent (the password is made when it is sent), nothing is created
    if (body.preview) {
      const co = (await query<RowDataPacket[]>('SELECT company_name, company_logo FROM company_settings LIMIT 1'))[0] || {};
      const cn = co.company_name || 'our company';
      const app0 = process.env.NEXT_PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}`;
      const v0 = { fullName, email: emailId, password: '(a temporary password is made when the mail is sent)', empCode, loginUrl: `${app0}/login`, companyLogo: buildCompanyLogoEmail(co.company_logo, cn).html, companyName: cn };
      return jsonSuccess({ to: emailId, subject: fillEmployeeTemplate(tmplRows[0].subject || '', v0), html: fillEmployeeTemplate(tmplRows[0].body || '', v0) + requiredDocsHtml(requiredDocs) });
    }
    const tempPassword = generateTempPassword();
    const id = uuidv4();
    const t = now();

    // mobile_no is required by the schema but is filled in by the employee
    // themselves during Complete Profile, just like alternate_mobile_no.
    await execute(
      `INSERT INTO employees (id, emp_code, email_id, official_email, full_name, mobile_no, password, status, created_on, must_change_password, required_documents)
       VALUES (?,?,?,?,?,?,?,?,?,1,?)`,
      [id, empCode, emailId, officialEmail || null, fullName, '', hashPassword(tempPassword), 'invited', t, requiredDocs.length ? JSON.stringify(requiredDocs) : null]
    );

    const companyRows = await query<RowDataPacket[]>('SELECT company_name, company_logo FROM company_settings LIMIT 1');
    const companyName = companyRows[0]?.company_name || 'our company';
    const { html: companyLogoHtml, attachment: logoAttachment } = buildCompanyLogoEmail(companyRows[0]?.company_logo, companyName);
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}`;

    const templateVars = {
      fullName,
      email: emailId,
      password: tempPassword,
      empCode,
      loginUrl: `${appUrl}/login`,
      companyLogo: companyLogoHtml,
      companyName,
    };
    const subject = fillEmployeeTemplate(tmplRows[0].subject || '', templateVars);
    // the template stays HR-editable; the compulsory-documents box is simply added under it
    const htmlBody = fillEmployeeTemplate(tmplRows[0].body || '', templateVars) + requiredDocsHtml(requiredDocs);
    const attachmentsJson = JSON.stringify(logoAttachment ? [logoAttachment] : []);

    const draftId = uuidv4();
    await execute(
      `INSERT INTO email_drafts (id, candidate_id, to_email, subject, body, cc, bcc, attachments, status, created_by, created_at, updated_at, template_name, candidate_name) VALUES (?,?,?,?,?,?,?,?,'draft',?,?,?,?,?)`,
      [draftId, null, emailId, subject, htmlBody, '', '', attachmentsJson, user.email, t, t, 'Employee Invite', fullName]
    ).catch(async () => {
      await execute(
        `INSERT INTO email_drafts (id, candidate_id, to_email, subject, body, cc, bcc, attachments, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,'draft',?,?,?)`,
        [draftId, null, emailId, subject, htmlBody, '', '', attachmentsJson, user.email, t, t]
      );
    });

    await execute(
      `INSERT INTO employee_credentials (id, employee_id, employee_name, emp_code, email, password, status, draft_id, created_by, created_at) VALUES (?,?,?,?,?,?,'draft',?,?,?)`,
      [uuidv4(), id, fullName, empCode, emailId, encryptSecret(tempPassword), draftId, user.email, t]
    );

    // Send the login details right away instead of leaving them as a draft for
    // HR to send by hand. If sending fails the draft stays in place, so the
    // invite still exists and can be re-sent from Employee Credentials.
    let emailSent = false;
    let emailError: string | undefined;
    try {
      const result = await sendDraftById(draftId, user);
      emailSent = result.success;
      emailError = result.error;
    } catch (e: any) {
      emailError = e?.message || 'Could not send the email';
    }

    await auditFrom(user, 'employee_invited', 'employee', id, { emp_code: empCode, email: emailId, required_documents: requiredDocs });
    return jsonSuccess({
      id, emp_code: empCode, email_sent: emailSent, email_error: emailError,
      message: emailSent
        ? `Invite sent to ${emailId}.`
        : `Employee created, but the email was NOT sent${emailError ? `: ${emailError}` : ''}. You can send it from Employee Credentials.`,
    }, 201);
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const POST = withApiLog(POST_handler);

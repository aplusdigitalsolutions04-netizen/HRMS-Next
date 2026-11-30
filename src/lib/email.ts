// @ts-nocheck
import nodemailer from 'nodemailer';
import { query } from './db';
import { RowDataPacket } from 'mysql2';
import MailComposer from 'nodemailer/lib/mail-composer';
import { decryptSecret, saveToSent } from './mailbox';
import { hasBlockHtml, plainToHtml, htmlToPlain, linkify, signatureHtml, STYLE } from './mail-format';

interface SmtpRow extends RowDataPacket {
  smtp_host: string;
  smtp_port: number;
  sender_email: string;
  sender_name: string;
  app_password: string;
  encryption: string;
}

// Templates and drafts are authored as plain text (a <textarea>, not a rich
// HTML editor) - they contain literal newlines and manually-typed bullets.
// HTML collapses bare whitespace, so sending that text as-is renders as one
// run-on paragraph. If the content doesn't already look like real HTML
// markup, wrap it so newlines/indentation are preserved as the author typed
// them, instead of touching every call site that composes an email body.
function toHtmlBody(content: string): string {
  // a mail written in the mail editor is paragraphs and lists: it gets the usual font and spacing
  if (hasBlockHtml(content)) return /^\s*<(p|ul|ol|blockquote)\b/i.test(content) ? `<div style="${STYLE}">${content}</div>` : content;
  return plainToHtml(content);
}

async function resolveSmtpConfig(asUser?: { id: string; type: string; accountId?: string }): Promise<SmtpRow | null> {
  if (asUser?.id) {
    // the account the person picked, otherwise their default one
    const personal = await query<SmtpRow[]>(
      'SELECT * FROM user_email_accounts WHERE user_id=? AND user_type=?' + (asUser.accountId ? ' AND id=?' : '') + ' ORDER BY is_default DESC, created_at ASC LIMIT 1',
      asUser.accountId ? [asUser.id, asUser.type, asUser.accountId] : [asUser.id, asUser.type]
    );
    if (personal.length > 0) return { ...personal[0], app_password: decryptSecret(personal[0].app_password) };
  }

  const rows = await query<SmtpRow[]>('SELECT * FROM smtp_settings LIMIT 1');
  return rows.length > 0 ? rows[0] : null;
}

function buildTransporter(s: SmtpRow) {
  const secure = (s.encryption || '').toUpperCase() === 'SSL';
  return nodemailer.createTransport({
    host: s.smtp_host,
    port: s.smtp_port || (secure ? 465 : 587),
    secure,
    auth: {
      user: s.sender_email,
      pass: s.app_password,
    },
    tls: {
      rejectUnauthorized: false,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
}

// Checks that the SMTP host/credentials actually authenticate, without
// sending any mail - used by the "Test Connection" buttons so testing
// doesn't spam an inbox every time someone clicks it.
export async function verifyEmailConnection(
  asUser?: { id: string; type: string }
): Promise<{ ok: boolean; message: string }> {
  try {
    const s = await resolveSmtpConfig(asUser);
    if (!s) {
      return { ok: false, message: 'No SMTP settings configured.' };
    }
    if (!s.smtp_host || !s.sender_email || !s.app_password) {
      return { ok: false, message: 'Incomplete SMTP configuration (missing host/sender/password).' };
    }

    const transporter = buildTransporter(s);
    await transporter.verify();
    return { ok: true, message: `Connected to ${s.smtp_host} as ${s.sender_email}.` };
  } catch (e: any) {
    return { ok: false, message: e?.message || 'Connection failed.' };
  }
}

interface SendEmailOptions {
  replyTo?: string;
  cc?: string;
  bcc?: string;
  attachments?: any;
  // If the acting user has connected their own webmail account (see
  // user_email_accounts / Profile > "My Email Account"), send through it
  // instead of the shared company SMTP account.
  asUser?: { id: string; type: string; accountId?: string };
}

// Same as sendEmail, but returns the actual SMTP error instead of a bare
// boolean - callers that surface failures to the user (rather than just
// logging "sent"/"failed") should use this so the error isn't stuck in
// server logs the user can't see on a live deployment.
export async function sendEmailDetailed(
  to: string,
  subject: string,
  html: string,
  options?: SendEmailOptions
): Promise<{ success: boolean; error?: string; rejected?: string[]; savedToSent?: boolean }> {
  // HRMS_MAIL_DRY_RUN=1: nothing is sent, the mail is only written to the log (used to test the mail flows without sending real mail)
  if (process.env.HRMS_MAIL_DRY_RUN === '1') {
    console.log(`[email dry-run] from=${options?.asUser ? (options.asUser.accountId || options.asUser.id) : 'company'} to=${to} subject=${JSON.stringify(subject)}`);
    return { success: true };
  }
  try {
    const s = await resolveSmtpConfig(options?.asUser);
    if (!s) {
      return { success: false, error: 'No SMTP settings configured.' };
    }

    if (!s.smtp_host || !s.sender_email || !s.app_password) {
      return { success: false, error: 'Incomplete SMTP configuration (missing host/sender/password).' };
    }

    const transporter = buildTransporter(s);

    try {
      await transporter.verify();
    } catch (verifyErr: any) {
      console.warn('[email] transporter.verify() warning (continuing):', verifyErr?.message || verifyErr);
    }

    let htmlBody = linkify(toHtmlBody(html));
    // the signature HR set (Settings > Communication) closes the mail, unless the text already ends with it
    try {
      const sig = await query<RowDataPacket[]>("SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('mail_signature_on','mail_signature','mail_signature_gap','mail_signature_line')");
      const m: Record<string, string> = {}; for (const r of sig) m[r.setting_key] = r.setting_value;
      const first = String(m.mail_signature || '').trim().split(String.fromCharCode(10))[0].trim();
      if (m.mail_signature_on === 'true' && first && !htmlToPlain(htmlBody).includes(first)) htmlBody += signatureHtml(m.mail_signature, m.mail_signature_gap || 'normal', m.mail_signature_line === 'true');
    } catch { /* no signature */ }
    const mailOptions: any = {
      from: s.sender_name ? `"${s.sender_name}" <${s.sender_email}>` : s.sender_email,
      to,
      subject,
      html: htmlBody,
      text: htmlToPlain(htmlBody),
    };

    if (options?.replyTo) mailOptions.replyTo = options.replyTo;
    // Cc / Bcc may be typed with commas, semicolons, spaces or new lines; the mail server only understands commas
    const addrs = (v?: string) => String(v || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
    const ccList = addrs(options?.cc), bccList = addrs(options?.bcc);
    if (ccList.length) mailOptions.cc = ccList.join(', ');
    if (bccList.length) mailOptions.bcc = bccList.join(', ');

    if (options?.attachments) {
      let atts = options.attachments;
      if (typeof atts === 'string') {
        try { atts = JSON.parse(atts); } catch { atts = []; }
      }
      if (Array.isArray(atts)) {
        // Attachments marked source: 'company_logo' carry no image data; load the
        // current logo from Company Settings now.
        if (atts.some(a => a && a.source === 'company_logo' && !a.content)) {
          const rows = await query<RowDataPacket[]>('SELECT company_logo FROM company_settings LIMIT 1');
          const m = String(rows[0]?.company_logo || '').match(/^data:([^;]+);base64,([\s\S]+)$/);
          atts = atts
            .map(a => (a && a.source === 'company_logo' && !a.content
              ? (m ? { ...a, content: m[2], encoding: 'base64', contentType: m[1] } : null)
              : a))
            .filter(Boolean);
        }
        mailOptions.attachments = atts.map(a => {
          const res: any = {};
          if (a.filename) res.filename = a.filename;
          if (a.path) res.path = a.path;
          if (a.content) res.content = a.content;
          if (a.contentType) res.contentType = a.contentType;
          // Referenced from the HTML body as <img src="cid:...">. Most email
          // clients (Gmail included) block/strip data: URI images outright,
          // but will render a cid-referenced inline attachment.
          if (a.cid) res.cid = a.cid;
          if (a.encoding) res.encoding = a.encoding;
          return res;
        });
      }
    }

    const toList = addrs(to);
    const rcpt = [...toList, ...ccList, ...bccList];
    // Employees brought in from TeamOffice carry a made-up address (teamoffice_0003@placeholder.local) until HR enters the real one.
    // The mail server accepts such a mail and it is simply never delivered, so refuse it here with a reason HR can act on.
    const fake = (x: string) => /@placeholder\.local$|\.(local|invalid|test|example)$/i.test(x);
    const fakeTo = toList.filter(fake);
    if (fakeTo.length && fakeTo.length === toList.length) return { success: false, error: `${fakeTo[0]} is not a real email address, so nothing was sent. Enter the employee's real email in Employee > Edit first.` };
    const raw: Buffer = await new MailComposer(mailOptions).compile().build();
    const info: any = await transporter.sendMail({ envelope: { from: s.sender_email, to: rcpt }, raw });
    const rejected: string[] = (info?.rejected || []).map(String);
    if (rejected.length) console.warn('[email] recipients refused by the mail server:', rejected.join(', '), info?.response || '');
    if (rejected.length >= rcpt.length) return { success: false, error: `The mail server refused every recipient (${rejected.join(', ')})`, rejected };
    // SMTP does not keep a copy; put it in the Sent folder of the mailbox it was sent from (the company account included).
    // The IMAP server is the one saved with the account, or the sending server's name with smtp. changed to imap.
    const savedToSent = await saveToSent(s as any, raw);
    return { success: true, rejected, savedToSent };
  } catch (e: any) {
    console.error('[email] Send failed:', e?.message || e);
    return { success: false, error: e?.message || 'Send failed.' };
  }
}

export async function sendEmail(
  to: string,
  subject: string,
  html: string,
  options?: SendEmailOptions
): Promise<boolean> {
  const result = await sendEmailDetailed(to, subject, html, options);
  return result.success;
}

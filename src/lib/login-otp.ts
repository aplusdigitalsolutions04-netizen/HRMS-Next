// @ts-nocheck
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { randomInt, randomUUID } from 'crypto';
import { hashPassword, verifyLoginPassword } from './auth';
import { sendEmailDetailed } from './email';
import { getConfig } from './app-config';
import { setScopeCompany } from './company-scope';
import { firstCompanyId } from './company';
import { requestsSender } from './request-mail';
import { titleCase } from './name-case';

// Sign-in with an email OTP: after the password is right, a 6-digit code is mailed and the sign-in is finished only with it.
// The finished sign-in (the answer of /api/token) is kept with the challenge until the code is right, and removed then. Only a hash of the code is stored.
// Switched on / off in Settings > Rules & Limits > Login security (on by default).
export const LOGIN_OTP_MINUTES = 5, LOGIN_OTP_TRIES = 5, LOGIN_OTP_RESEND_SECONDS = 60;

let ready: Promise<void> | null = null;
export function ensureLoginOtpTable() {
  if (!ready) ready = execute(`CREATE TABLE IF NOT EXISTS login_otps (
    challenge CHAR(36) NOT NULL PRIMARY KEY, email VARCHAR(190) NOT NULL, otp_hash VARCHAR(255) NOT NULL, payload MEDIUMTEXT NOT NULL,
    expires_at DATETIME NOT NULL, attempts INT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL, sent_at DATETIME NOT NULL
  )`).then(() => undefined).catch((e) => { ready = null; throw e; });
  return ready;
}
export async function loginOtpEnabled(): Promise<boolean> {
  try { const c = await getConfig(); return c.login_otp !== false; } catch { return true; }
}
export const maskEmail = (e: string) => { const [u, d] = String(e).split('@'); return (u.length <= 2 ? u[0] + '*' : u.slice(0, 2) + '*'.repeat(Math.min(6, u.length - 2))) + '@' + (d || ''); };

// The code goes out from the mailbox HR connected on My Mail and marked "Use for employee requests" (the same one the request mails use), in the
// company of the person. When no mailbox is marked, the SMTP of the company (Settings > General > SMTP Settings) is used, so nobody is locked out.
export async function sendOtpMail(email: string, subject: string, html: string): Promise<boolean> {
  try {
    const emp = (await query<RowDataPacket[]>('/*all-companies*/ SELECT company_id FROM employees WHERE LOWER(email_id) = LOWER(?) AND is_deleted = 0 LIMIT 1', [email]))[0];
    setScopeCompany(emp?.company_id || await firstCompanyId());
  } catch { /* the default company is used */ }
  const asUser = await requestsSender().catch(() => null);
  if (asUser) { const r = await sendEmailDetailed(email, subject, html, { asUser }); if (r.success) return true; }
  return !!(await sendEmailDetailed(email, subject, html)).success;
}
async function sendCode(email: string, otp: string, name: string): Promise<boolean> {
  const safe = (titleCase(name) || 'there').replace(/[<>&]/g, '');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#33231a"><p>Hello ${safe},</p><p>Your sign-in code is:</p>
    <p style="font-size:26px;font-weight:700;letter-spacing:6px;margin:12px 0">${otp}</p>
    <p>It is valid for ${LOGIN_OTP_MINUTES} minutes and can be used once. If you did not try to sign in, change your password and tell HR.</p></div>`;
  return sendOtpMail(email, 'Your sign-in code', html);
}

// Starts the challenge for a finished sign-in. Returns the answer for the browser, or { error } when the mail could not be sent.
export async function startLoginOtp(email: string, name: string, payload: any): Promise<any> {
  await ensureLoginOtpTable();
  await execute('DELETE FROM login_otps WHERE expires_at < DATE_SUB(NOW(), INTERVAL 1 DAY)');
  const challenge = randomUUID(), otp = String(randomInt(0, 1000000)).padStart(6, '0');
  await execute(`INSERT INTO login_otps (challenge, email, otp_hash, payload, expires_at, attempts, created_at, sent_at) VALUES (?,?,?,?, DATE_ADD(NOW(), INTERVAL ${LOGIN_OTP_MINUTES} MINUTE), 0, NOW(), NOW())`,
    [challenge, email.toLowerCase(), hashPassword(otp), JSON.stringify(payload)]);
  if (!(await sendCode(email, otp, name))) { await execute('DELETE FROM login_otps WHERE challenge = ?', [challenge]); return { error: 'Could not send the sign-in code by email right now. Please contact HR.' }; }
  return { otp_required: true, challenge, email_masked: maskEmail(email), minutes: LOGIN_OTP_MINUTES };
}
export async function resendLoginOtp(challenge: string): Promise<{ error?: string; status?: number; ok?: boolean }> {
  await ensureLoginOtpTable();
  const row = (await query<RowDataPacket[]>('SELECT * FROM login_otps WHERE challenge = ?', [challenge]))[0];
  if (!row) return { error: 'This sign-in has expired. Please sign in again.', status: 410 };
  if (Date.now() - new Date(row.sent_at).getTime() < LOGIN_OTP_RESEND_SECONDS * 1000) return { error: `Please wait ${LOGIN_OTP_RESEND_SECONDS} seconds before asking for another code`, status: 429 };
  const otp = String(randomInt(0, 1000000)).padStart(6, '0');
  await execute(`UPDATE login_otps SET otp_hash = ?, attempts = 0, sent_at = NOW(), expires_at = DATE_ADD(NOW(), INTERVAL ${LOGIN_OTP_MINUTES} MINUTE) WHERE challenge = ?`, [hashPassword(otp), challenge]);
  const name = String(JSON.parse(row.payload)?.user?.name || '');
  if (!(await sendCode(row.email, otp, name))) return { error: 'Could not send the code right now.', status: 503 };
  return { ok: true };
}
// Checks the code. Right: the kept sign-in is returned (once). Wrong: the number of tries goes up; too many wrong ones end the challenge.
export async function checkLoginOtp(challenge: string, code: string): Promise<{ payload?: any; error?: string; status?: number }> {
  await ensureLoginOtpTable();
  const row = (await query<RowDataPacket[]>('SELECT * FROM login_otps WHERE challenge = ?', [String(challenge || '')]))[0];
  if (!row) return { error: 'This sign-in has expired. Please sign in again.', status: 410 };
  if (new Date(row.expires_at).getTime() < Date.now()) { await execute('DELETE FROM login_otps WHERE challenge = ?', [row.challenge]); return { error: 'The code has expired. Please sign in again.', status: 410 }; }
  if (row.attempts >= LOGIN_OTP_TRIES) { await execute('DELETE FROM login_otps WHERE challenge = ?', [row.challenge]); return { error: 'Too many wrong codes. Please sign in again.', status: 429 }; }
  if (!/^\d{6}$/.test(String(code || '').trim()) || !verifyLoginPassword(String(code).trim(), row.otp_hash)) {
    await execute('UPDATE login_otps SET attempts = attempts + 1 WHERE challenge = ?', [row.challenge]);
    return { error: `Wrong code. ${Math.max(0, LOGIN_OTP_TRIES - row.attempts - 1)} tries left.`, status: 401 };
  }
  await execute('DELETE FROM login_otps WHERE challenge = ?', [row.challenge]);
  return { payload: JSON.parse(row.payload) };
}

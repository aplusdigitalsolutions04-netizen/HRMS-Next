// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest, NextResponse } from 'next/server';
import { randomInt } from 'crypto';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { hashPassword } from '@/lib/auth';
import { sendOtpMail } from '@/lib/login-otp';
import { employeeCodes, getStatuses } from '@/lib/status-master';
import { ensureOtpTable, getOtpRow, normEmail, OTP_MINUTES, OTP_RESEND_SECONDS } from '@/lib/password-reset';
import { titleCase } from '@/lib/name-case';

// Employee enters the email -> an OTP is mailed. The answer is the same whether the email exists or not (nobody can find out who works here).
async function POST_handler(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const email = normEmail(body.email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return NextResponse.json({ detail: 'Enter a valid email address' }, { status: 422 });
    const generic = { message: `An OTP has been sent to your email. It is valid for ${OTP_MINUTES} minutes.` };

    const emps = await query<RowDataPacket[]>('SELECT id, full_name, status FROM employees WHERE LOWER(email_id) = ? AND is_deleted = 0', [email]);
    // only an email that is in the system gets an OTP, and only when the account may log in (Settings > Status Master > Can log in)
    if (emps.length === 0) return NextResponse.json({ detail: 'This email is not registered. Please check it, or contact HR.' }, { status: 404 });
    const loginable = await employeeCodes('can_login');
    if (!emps.some(e => loginable.includes(e.status))) {
      const row = (await getStatuses('employee', true)).find(s => s.code === emps[0].status);
      return NextResponse.json({ detail: `Your account is ${row?.label || emps[0].status}. Please contact HR to activate your account.` }, { status: 403 });
    }

    await ensureOtpTable();
    const old = await getOtpRow(email);
    if (old && Date.now() - new Date(old.created_at).getTime() < OTP_RESEND_SECONDS * 1000) {
      return NextResponse.json({ detail: `Please wait ${OTP_RESEND_SECONDS} seconds before asking for another OTP` }, { status: 429 });
    }

    const otp = String(randomInt(0, 1000000)).padStart(6, '0');
    await execute(
      `INSERT INTO password_reset_otps (email, otp_hash, expires_at, attempts, created_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ${OTP_MINUTES} MINUTE), 0, NOW())
       ON DUPLICATE KEY UPDATE otp_hash = VALUES(otp_hash), expires_at = VALUES(expires_at), attempts = 0, created_at = NOW()`,
      [email, hashPassword(otp)]
    );
    const name = (titleCase(emps[0].full_name) || 'there').replace(/[<>&]/g, '');
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#33231a"><p>Hello ${name},</p>
      <p>Your OTP to reset your password is:</p><p style="font-size:26px;font-weight:700;letter-spacing:6px;margin:12px 0">${otp}</p>
      <p>It is valid for ${OTP_MINUTES} minutes and can be used once. If you did not ask for it, you can ignore this mail.</p></div>`;
    const sent = await sendOtpMail(email, 'Your password reset OTP', html);
    if (!sent) {
      await execute('DELETE FROM password_reset_otps WHERE email = ?', [email]);
      console.error('[forgot-password] OTP mail failed');
      return NextResponse.json({ detail: 'Could not send the OTP email right now. Please contact HR.' }, { status: 503 });
    }
    return NextResponse.json(generic);
  } catch (e: any) {
    console.error('[forgot-password/request]', e?.message || e);
    return NextResponse.json({ detail: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}

export const POST = withApiLog(POST_handler);

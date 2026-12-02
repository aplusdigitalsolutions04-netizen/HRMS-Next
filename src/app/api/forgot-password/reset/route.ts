// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest, NextResponse } from 'next/server';
import { execute, query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { hashPassword, verifyPassword } from '@/lib/auth';
import { validatePassword } from '@/lib/password-policy';
import { encryptSecret } from '@/lib/mailbox';
import { clearFailures } from '@/lib/login-guard';
import { employeeCodes } from '@/lib/status-master';
import { getOtpRow, normEmail, OTP_MAX_TRIES } from '@/lib/password-reset';

// Employee sends email + OTP + new password. The OTP works once; after the change nothing asks for a new password again (must_change_password is cleared).
async function POST_handler(req: NextRequest) {
  try {
    const b = await req.json().catch(() => ({}));
    const email = normEmail(b.email), otp = String(b.otp || '').trim(), pw = String(b.new_password || '');
    const BAD = { detail: 'The OTP is wrong or has expired. Ask for a new one.' };
    if (!email || !/^\d{6}$/.test(otp) || !pw) return NextResponse.json({ detail: 'Email, the 6-digit OTP and the new password are required' }, { status: 422 });

    const row = await getOtpRow(email);
    if (!row || new Date(row.expires_at).getTime() < Date.now() || Number(row.attempts) >= OTP_MAX_TRIES) {
      if (row) await execute('DELETE FROM password_reset_otps WHERE email = ?', [email]);
      return NextResponse.json(BAD, { status: 400 });
    }
    if (!verifyPassword(otp, row.otp_hash)) {
      await execute('UPDATE password_reset_otps SET attempts = attempts + 1 WHERE email = ?', [email]);
      return NextResponse.json(BAD, { status: 400 });
    }

    const rule = await validatePassword(pw, email);
    if (rule) return NextResponse.json({ detail: rule }, { status: 422 });   // the OTP stays valid so the person can pick another password

    const loginable = await employeeCodes('can_login');
    const emps = (await query<RowDataPacket[]>('SELECT id, status FROM employees WHERE LOWER(email_id) = ? AND is_deleted = 0', [email])).filter(e => loginable.includes(e.status));
    if (emps.length === 0) return NextResponse.json(BAD, { status: 400 });
    await execute('DELETE FROM password_reset_otps WHERE email = ?', [email]);   // single use
    const hashed = hashPassword(pw);
    for (const e of emps) {
      await execute('UPDATE employees SET password = ?, must_change_password = 0 WHERE id = ?', [hashed, e.id]);
      await execute('UPDATE employee_credentials SET password = ? WHERE employee_id = ? ORDER BY created_at DESC LIMIT 1', [encryptSecret(pw), e.id]).catch(() => {});
    }
    await clearFailures(email);   // a login lock caused by wrong tries is lifted, so the new password works at once
    return NextResponse.json({ message: 'Password changed. You can log in with the new password.' });
  } catch (e: any) {
    console.error('[forgot-password/reset]', e?.message || e);
    return NextResponse.json({ detail: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}

export const POST = withApiLog(POST_handler);

// @ts-nocheck
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';

// Forgot password: a 6-digit OTP is mailed to the employee. Only a hash of it is stored, it lives 5 minutes, allows a few wrong tries and works once.
export const OTP_MINUTES = 5;
export const OTP_MAX_TRIES = 5;
export const OTP_RESEND_SECONDS = 60;

let ready: Promise<void> | null = null;
export function ensureOtpTable() {
  if (!ready) {
    ready = execute(`CREATE TABLE IF NOT EXISTS password_reset_otps (
      email VARCHAR(190) NOT NULL PRIMARY KEY,
      otp_hash VARCHAR(255) NOT NULL,
      expires_at DATETIME NOT NULL,
      attempts INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL
    )`).then(() => undefined).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export const normEmail = (v: any) => String(v || '').trim().toLowerCase().slice(0, 150);
export async function getOtpRow(email: string) {
  await ensureOtpTable();
  return (await query<RowDataPacket[]>('SELECT * FROM password_reset_otps WHERE email = ?', [email]))[0] || null;
}

// @ts-nocheck
// Two HR-owned attendance rules (Settings > Attendance Settings):
//   1. Hours of a day -> Full day / Half day / no attendance   (full_day_hours, half_day_hours)
//   2. The last time a month's attendance can still be corrected by an employee (month end + a cut-off time),
//      which HR can re-open for everybody or for one employee (table correction_unlocks).
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';

const p2 = (n: number) => String(n).padStart(2, '0');

async function setting(key: string): Promise<string | null> {
  const r = await query<RowDataPacket[]>('SELECT setting_value FROM system_settings WHERE setting_key = ?', [key]);
  return r.length && r[0].setting_value !== null ? String(r[0].setting_value) : null;
}

export async function getHourRules(): Promise<{ full: number; half: number }> {
  const f = parseFloat((await setting('attendance_full_day_hours')) || '');
  const h = parseFloat((await setting('attendance_half_day_hours')) || '');
  const full = f > 0 ? f : 8.5;
  let half = h > 0 ? h : 4.5;
  if (half > full) half = full;
  return { full, half };
}

// 'full' | 'half' | 'none' for a day's worked hours
export function dayKindByHours(hours: number, rules: { full: number; half: number }): 'full' | 'half' | 'none' {
  if (hours + 1e-9 >= rules.full) return 'full';
  if (hours + 1e-9 >= rules.half) return 'half';
  return 'none';
}

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
export async function getCorrectionCutoffTime(): Promise<string> {
  const v = ((await setting('correction_cutoff_time')) || '').trim();
  return HHMM.test(v) ? v.padStart(5, '0') : '20:00';
}

export async function ensureUnlockTable() {
  await execute(`CREATE TABLE IF NOT EXISTS correction_unlocks (
    id VARCHAR(36) PRIMARY KEY, ym CHAR(7) NOT NULL, emp_code VARCHAR(50) NOT NULL DEFAULT '', until_at DATETIME NOT NULL,
    note VARCHAR(255) NULL, created_by VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (ym, emp_code)
  )`);
}

// The moment a month's attendance closes for correction requests: the last day of the month at the cut-off time
export async function monthCloseAt(ym: string): Promise<Date> {
  const [y, m] = ym.split('-').map(Number);
  const [hh, mm] = (await getCorrectionCutoffTime()).split(':').map(Number);
  return new Date(y, m, 0, hh, mm, 0, 0); // day 0 of the next month = last day of this month
}

export const fmtClose = (d: Date) => `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;

// Can this employee still raise a correction request for this date?
//   open: yes/no; closesAt: when the month closes (or the HR extension ends); unlocked: HR re-opened it.
export async function correctionWindow(dateStr: string, empCode: string, now: Date = new Date()): Promise<{ open: boolean; closesAt: Date; unlocked: boolean; message: string }> {
  const ym = String(dateStr).slice(0, 7);
  const closesAt = await monthCloseAt(ym);
  if (now <= closesAt) return { open: true, closesAt, unlocked: false, message: '' };
  await ensureUnlockTable();
  const u = await query<RowDataPacket[]>("SELECT until_at FROM correction_unlocks WHERE ym = ? AND emp_code IN ('', ?) AND until_at >= ? ORDER BY until_at DESC LIMIT 1", [ym, empCode, now]);
  if (u.length) return { open: true, closesAt: new Date(u[0].until_at), unlocked: true, message: '' };
  return { open: false, closesAt, unlocked: false, message: `Corrections for this month closed on ${fmtClose(closesAt)}. Please ask HR to re-open it.` };
}

// @ts-nocheck
import { query } from './db';
import { RowDataPacket } from 'mysql2';
import { getStatuses, employeeCodesWithout } from './status-master';
import { getLeaveCodes } from './leave-codes';

// The month of each employee in numbers, for the Attendance Summary page and its PDF:
//   total_days     days in the month
//   working_days   days in the month except the weekly offs (Settings > Attendance, default Saturday and Sunday)
//   present / absent / wfh / leave   days counted by what each attendance status means (Settings > Status Master)
//   expected_hours working_days x the hours of a working day (Settings > Attendance, default 8.5)
//   worked_hours   the hours recorded
export type MonthFigures = { total_days: number; working_days: number; present: number; absent: number; wfh: number; week_off: number; leave: number; cl: number; upl: number; expected_hours: number; worked_hours: number };

export async function monthSettings(): Promise<{ off: Set<number>; daily: number }> {
  const rows = await query<RowDataPacket[]>("SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('attendance_weekly_off_days', 'attendance_daily_hours')");
  const m: Record<string, string> = {}; for (const r of rows) m[r.setting_key] = r.setting_value;
  const offTxt = m.attendance_weekly_off_days !== undefined && m.attendance_weekly_off_days !== null ? String(m.attendance_weekly_off_days) : '0,6';
  const off = new Set(offTxt.split(',').map(x => x.trim()).filter(x => /^[0-6]$/.test(x)).map(Number));
  const d = Number(m.attendance_daily_hours);
  return { off, daily: d > 0 && d <= 24 ? d : 8.5 };
}

export async function monthFigures(month: number, year: number): Promise<{ byCode: Map<string, MonthFigures>; total_days: number; working_days: number; daily: number; expected_hours: number }> {
  const { off, daily } = await monthSettings();
  const lc = await getLeaveCodes();
  const last = new Date(year, month, 0).getDate();
  let working = 0;
  for (let d = 1; d <= last; d++) if (!off.has(new Date(year, month - 1, d).getDay())) working++;
  const statuses = await getStatuses('attendance', true);
  const kind = new Map(statuses.map(s => [s.code, s]));
  const rows = await query<RowDataPacket[]>(
    'SELECT emp_code, status, COUNT(*) AS n, COALESCE(SUM(working_hours), 0) AS hrs FROM attendance WHERE MONTH(attendance_date) = ? AND YEAR(attendance_date) = ? GROUP BY emp_code, status',
    [month, year]
  );
  const byCode = new Map<string, MonthFigures>();
  const expected = Math.round(working * daily * 100) / 100;
  for (const r of rows) {
    const f = byCode.get(r.emp_code) || { total_days: last, working_days: working, present: 0, absent: 0, wfh: 0, week_off: 0, leave: 0, cl: 0, upl: 0, expected_hours: expected, worked_hours: 0 };
    const s = kind.get(r.status);
    const n = Number(r.n) || 0;
    const b = s ? s.behavior : '';
    const pw = s ? Number(s.present_weight) || 0 : 0;
    if (b === 'present' || b === 'half_day' || b === 'extra_work') f.present += n * pw;
    else if (b === 'absent') f.absent += n * Math.max(0, Number(s.unpaid_weight) || 1);
    else if (b === 'wfh') f.wfh += n;
    else if (b === 'week_off') f.week_off += n;
    else if (b === 'other') f.leave += n * (1 - pw); // a leave day; a half leave counts a half
    if (b === 'half_day') f.absent += n * (Number(s.unpaid_weight) || 0);
    // Casual Leave (a half one counts half) and Unpaid Leave days on their own
    if (r.status === lc.paid) f.cl += n; else if (r.status === lc.paidHalf) f.cl += n * 0.5; else if (r.status === lc.unpaid) f.upl += n;
    f.worked_hours += Number(r.hrs) || 0;
    byCode.set(r.emp_code, f);
  }
  for (const f of byCode.values()) { f.present = Math.round(f.present * 100) / 100; f.absent = Math.round(f.absent * 100) / 100; f.leave = Math.round(f.leave * 100) / 100; f.cl = Math.round(f.cl * 100) / 100; f.upl = Math.round(f.upl * 100) / 100; f.worked_hours = Math.round(f.worked_hours * 100) / 100; }
  return { byCode, total_days: last, working_days: working, daily, expected_hours: expected };
}

export const emptyFigures = (total: number, working: number, expected: number): MonthFigures => ({ total_days: total, working_days: working, present: 0, absent: 0, wfh: 0, week_off: 0, leave: 0, cl: 0, upl: 0, expected_hours: expected, worked_hours: 0 });
export { employeeCodesWithout };

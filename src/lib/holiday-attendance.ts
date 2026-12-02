// @ts-nocheck
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { getStatuses } from './status-master';
import { resolveAttendanceStatus, getHalfDayThreshold, getWeeklyOffDays } from './teamoffice';
import { getHolidayDates } from './holidays';
import { recalcAttendanceSummary } from './attendance-summary';

// When HR removes a day from the Holiday Calendar, the days already saved for it must stop being holiday days: people who came in were saved as
// Extra Work, and everybody else as Holiday. Each such day is worked out again as a normal day (Present / Half Day by the hours, Absent when nobody
// came in, Week Off / Extra Work only when it is a weekly off day). HR's own entries (Manual entry: ...) and leave / WFH days are never touched.
export async function refreshDayAfterHolidayRemoved(date: string): Promise<number> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 0;
  const statuses = await getStatuses('attendance', true);
  const holidayLike = new Set(statuses.filter(s => s.behavior === 'extra_work' || s.behavior === 'holiday').map(s => s.code));
  if (!holidayLike.size) return 0;
  const rows = await query<RowDataPacket[]>(
    "SELECT id, emp_code, in_time, out_time, working_hours, status, remark FROM attendance WHERE attendance_date = ? AND (remark IS NULL OR remark NOT LIKE 'Manual entry%')", [date]);
  const threshold = await getHalfDayThreshold();
  const touched = new Set<string>();
  let changed = 0;
  for (const r of rows) {
    if (!holidayLike.has(r.status)) continue;
    const clean = (t: any) => (t && String(t) !== '--:--' ? String(t) : '');
    const inTime = clean(r.in_time), outTime = clean(r.out_time);
    const { status } = await resolveAttendanceStatus({ rawStatus: '', inTime, outTime, hours: Number(r.working_hours) || 0, threshold, isHoliday: false, date });
    if (status !== r.status) {
      await execute('UPDATE attendance SET status = ? WHERE id = ?', [status, r.id]);
      touched.add(String(r.emp_code));
      changed++;
    }
  }
  const d = new Date(date + 'T00:00:00Z');
  for (const code of touched) await recalcAttendanceSummary(code, d.getUTCMonth() + 1, d.getUTCFullYear()).catch(() => {});
  return changed;
}

// Days saved as Extra Work / Holiday that are no longer a holiday or a weekly off (the holiday was removed earlier, or the weekly off days were changed):
// worked out again as normal days. Cheap when there is nothing to do, so it can run whenever the Holiday Calendar is opened.
export async function refreshStaleHolidayDays(year: number): Promise<number> {
  const statuses = await getStatuses('attendance', true);
  const codes = statuses.filter(s => s.behavior === 'extra_work' || s.behavior === 'holiday').map(s => s.code);
  if (!codes.length || !year) return 0;
  const days = await query<RowDataPacket[]>(
    `SELECT DISTINCT DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d FROM attendance WHERE YEAR(attendance_date) = ? AND status IN (${codes.map(() => '?').join(',')}) AND (remark IS NULL OR remark NOT LIKE 'Manual entry%')`,
    [year, ...codes]);
  if (!days.length) return 0;
  const off = await getWeeklyOffDays();
  const hol = await getHolidayDates(`${year}-01-01`, `${year}-12-31`);
  let changed = 0;
  for (const { d } of days) {
    if (hol.has(d) || off.includes(new Date(d + 'T00:00:00Z').getUTCDay())) continue;
    changed += await refreshDayAfterHolidayRemoved(d);
  }
  return changed;
}

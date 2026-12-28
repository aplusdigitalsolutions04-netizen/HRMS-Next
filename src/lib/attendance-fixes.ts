// @ts-nocheck
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { forEachCompany } from './company';
import { attendanceByBehavior, attendanceCodesByBehavior } from './status-master';
import { getLeaveAllocOrder } from './leave-codes';
import { markLeaveDays, rebalanceLeaveYears, parseSkipDates } from './leave-attendance';
import { logAttendanceChange } from './attendance-changes';

// Two corrections to attendance that was saved before these rules existed. Each runs once (a flag in system_settings), then never again.
//   1. a day in the past with an IN punch and no OUT punch is a Half Day (until the person applies for a correction and it is approved).
//      Only the running month and the one before it: older months are settled and their salary is not changed behind anyone's back
//   2. approved leave that did not reach a day because the day was stored as an Absent with 00:00 / 00:00 (looked like a punch) is put on that day now
const FLAG = 'cfg_attendance_fixes_v1';

async function halfDayForMissingOut() {
  await forEachCompany(async () => {
    const hd = (await attendanceByBehavior('half_day'))?.code || 'HD';
    const presentCodes = await attendanceCodesByBehavior('present');
    if (!presentCodes.length) return;
    const rows = await query<RowDataPacket[]>(
      `SELECT id, emp_code, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS d, in_time, out_time, status FROM attendance
       WHERE in_time IS NOT NULL AND in_time <> '00:00:00' AND (out_time IS NULL OR out_time = '00:00:00') AND attendance_date < CURDATE() AND attendance_date >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01')
         AND status IN (${presentCodes.map(() => '?').join(',')}) AND (remark IS NULL OR remark NOT LIKE 'Manual entry%')`, presentCodes);
    for (const r of rows) {
      await execute('UPDATE attendance SET status = ? WHERE id = ?', [hd, r.id]);
      await logAttendanceChange(r.emp_code, r.d, r, { ...r, status: hd }, 'system', 'system', 'IN punch without an OUT punch');
    }
  });
}

async function leaveOverAbsentDays() {
  const absent = await attendanceCodesByBehavior('absent');
  if (!absent.length) return;
  const people = await query<RowDataPacket[]>(
    `SELECT DISTINCT lr.employee_id FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id JOIN attendance a ON a.emp_code = e.emp_code AND a.attendance_date BETWEEN lr.start_date AND lr.end_date
     WHERE lr.status = 'Approved' AND a.status IN (${absent.map(() => '?').join(',')}) AND a.in_time = '00:00:00' AND a.attendance_date >= DATE_SUB(CURDATE(), INTERVAL 400 DAY)`, absent);
  const order = await getLeaveAllocOrder();
  for (const p of people) {
    const leaves = await query<RowDataPacket[]>("SELECT id, start_date, end_date, duration, skip_dates FROM leave_requests WHERE employee_id = ? AND status = 'Approved' AND end_date >= DATE_SUB(CURDATE(), INTERVAL 400 DAY) ORDER BY start_date, id", [p.employee_id]);
    if (order === 'date') {
      const years = [...new Set(leaves.flatMap(l => [new Date(l.start_date).getFullYear(), new Date(l.end_date).getFullYear()]))];
      await rebalanceLeaveYears(p.employee_id, years, 'system');
    } else {
      for (const l of leaves) await markLeaveDays(p.employee_id, l.start_date, l.end_date, l.duration, 'system', parseSkipDates(l.skip_dates));
    }
  }
}

export async function runAttendanceFixesOnce() {
  try {
    const done = await query<RowDataPacket[]>('SELECT id FROM system_settings WHERE setting_key = ?', [FLAG]);
    if (done.length > 0) return;
    await execute('INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES (?, ?, NOW())', [FLAG, 'started']);
    await halfDayForMissingOut();
    await leaveOverAbsentDays();
    await execute('UPDATE system_settings SET setting_value = ? WHERE setting_key = ?', ['done', FLAG]);
    console.log('[attendance-fixes] done');
  } catch (e: any) { console.error('[attendance-fixes] failed:', e?.message || e); }
}

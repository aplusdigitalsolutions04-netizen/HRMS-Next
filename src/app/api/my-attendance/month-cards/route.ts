// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { monthFigures, monthSettings } from '@/lib/attendance-month';
import { getHolidayDates } from '@/lib/holidays';
import { getLeaveCodes } from '@/lib/leave-codes';

const p2 = (n: number) => String(n).padStart(2, '0');

// The cards of the employee dashboard for one month (this month unless ?month=&year=):
//   cl / upl     Casual Leave and Unpaid Leave days (a half Casual Leave counts as half)
//   week_off     weekly off days of the month (Settings > Attendance Settings > weekly off days)
//   wfh          Work From Home days
//   present      days present (half days count as half) plus WFH days; a week off / holiday worked is Extra Work, not a present day
//   working_days days of the month - weekly offs - holidays (a holiday on a weekly off is taken off once)
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const emp = (await query<RowDataPacket[]>('SELECT emp_code FROM employees WHERE email_id = ?', [user.email || user.id]))[0];
    if (!emp) return jsonError('Employee not found', 404);
    const sp = new URL(req.url).searchParams;
    const now = new Date();
    const month = parseInt(sp.get('month') || '') || now.getMonth() + 1;
    const year = parseInt(sp.get('year') || '') || now.getFullYear();

    const last = new Date(year, month, 0).getDate();
    const { off } = await monthSettings();
    const hol = await getHolidayDates(`${year}-${p2(month)}-01`, `${year}-${p2(month)}-${p2(last)}`);
    let weekOff = 0, holidays = 0;
    for (let d = 1; d <= last; d++) {
      const isOff = off.has(new Date(year, month - 1, d).getDay());
      if (isOff) weekOff++;
      else if (hol.has(`${year}-${p2(month)}-${p2(d)}`)) holidays++;
    }
    const f = await monthFigures(month, year);
    const x = f.byCode.get(emp.emp_code);
    const lc = await getLeaveCodes();
    const rows = await query<RowDataPacket[]>(
      "SELECT status, COUNT(*) AS n FROM attendance WHERE emp_code = ? AND MONTH(attendance_date) = ? AND YEAR(attendance_date) = ? AND status IN (?, ?, ?) GROUP BY status",
      [emp.emp_code, month, year, lc.paid, lc.paidHalf, lc.unpaid]);
    const n = (st: string) => Number(rows.find(r => r.status === st)?.n) || 0;
    const r1 = (v: number) => Math.round(v * 100) / 100;

    // working days that have already come (the whole month for a past month, up to today for this month, none for a month to come):
    // the attendance percentage is worked out on these, so a month that has just begun is not shown as "poor"
    const today = new Date(); const todayStr = `${today.getFullYear()}-${p2(today.getMonth() + 1)}-${p2(today.getDate())}`;
    let soFar = 0;
    for (let d = 1; d <= last; d++) {
      const ds = `${year}-${p2(month)}-${p2(d)}`;
      if (ds > todayStr) break;
      if (!off.has(new Date(year, month - 1, d).getDay()) && !hol.has(ds)) soFar++;
    }
    const present = r1((x ? x.present : 0) + (x ? x.wfh : 0));
    const leave = r1(x ? x.leave : 0);
    const absent = r1(x ? x.absent : 0);
    return jsonSuccess({
      month, year, total_days: last, working_days: last - weekOff - holidays, working_days_so_far: soFar, week_off: weekOff, holidays,
      cl: r1(n(lc.paid) + n(lc.paidHalf) * 0.5), upl: n(lc.unpaid), wfh: x ? x.wfh : 0, present, office_present: r1(x ? x.present : 0), absent, leave,
      attendance_pct: soFar > 0 ? Math.round(Math.min(100, (present / soFar) * 100) * 10) / 10 : 0,
      // present or on a leave that was approved, out of the working days so far: how steady the month was
      consistency_pct: soFar > 0 ? Math.round(Math.min(100, ((present + leave) / soFar) * 100) * 10) / 10 : 0,
    });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);

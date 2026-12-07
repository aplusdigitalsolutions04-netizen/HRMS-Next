// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, hasAnyPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { deptSqlFor } from '@/lib/emp-dept';
import { employeeCodesWithout } from '@/lib/status-master';
import { monthFigures, emptyFigures } from '@/lib/attendance-month';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return new Response(JSON.stringify({ detail: 'Insufficient permissions' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    if (!hasAnyPermission(user, ['view_attendance'])) return jsonError('Insufficient permissions', 403);
    const { searchParams } = new URL(req.url);
    const monthParam = searchParams.get('month');
    const yearParam = searchParams.get('year');

    let summary: RowDataPacket[];
    let selectedMonth: number | null = null;
    let selectedYear: number | null = null;

    // Start from employees (not attendance_summary) so employees with no
    // summary rows yet for the selected period still show up (with zeroed
    // stats), instead of silently disappearing from the list. Only employees
    // who have actually left the company ('dropped') are excluded.
    const baseSelect = `e.emp_code as employee_code, MAX(e.full_name) as employee_name, COALESCE(NULLIF(MAX(asm.department), ''), ${deptSqlFor('MAX(e.designation)')}) as department, MIN(asm.attendance_from_date) as attendance_from_date, MAX(asm.attendance_to_date) as attendance_to_date, COALESCE(SUM(asm.total_present_days),0) as total_present_days, COALESCE(SUM(asm.total_absent_days),0) as total_absent_days, COALESCE(SUM(asm.total_working_hours),0) as total_working_hours, MAX(asm.performance) as performance, MAX(asm.is_verified) as is_verified, GROUP_CONCAT(DISTINCT asm.id) as summary_ids`;
    let joinCondition = 'asm.employee_code = e.emp_code';
    let params: any[] = [];

    if (monthParam && yearParam) {
      selectedMonth = parseInt(monthParam);
      selectedYear = parseInt(yearParam);
      joinCondition += ' AND MONTH(asm.attendance_from_date)=? AND YEAR(asm.attendance_from_date)=?';
      params = [selectedMonth, selectedYear];
    } else if (monthParam) {
      selectedMonth = parseInt(monthParam);
      joinCondition += ' AND MONTH(asm.attendance_from_date)=?';
      params = [selectedMonth];
    } else if (yearParam) {
      selectedYear = parseInt(yearParam);
      joinCondition += ' AND YEAR(asm.attendance_from_date)=?';
      params = [selectedYear];
    }

    // Employees whose status is switched off for "In attendance" (Settings > Status Master) are left out.
    const excluded = await employeeCodesWithout('in_attendance');
    const excludeSql = excluded.length ? `AND e.status NOT IN (${excluded.map(() => '?').join(',')})` : '';
    summary = await query<RowDataPacket[]>(
      `SELECT ${baseSelect}
       FROM employees e
       LEFT JOIN attendance_summary asm ON ${joinCondition}
       WHERE e.is_deleted = 0 ${excludeSql}
       GROUP BY e.emp_code
       ORDER BY employee_name`,
      [...params, ...excluded]
    );
    
    const availableMonths = await query<RowDataPacket[]>('SELECT DISTINCT MONTH(attendance_from_date) as month FROM attendance_summary ORDER BY month');
    const availableYears = await query<RowDataPacket[]>('SELECT DISTINCT YEAR(attendance_from_date) as year FROM attendance_summary ORDER BY year DESC');
    
    // the month in numbers (total days, working days, absent, WFH, leave, expected hours), when one month of one year is picked
    let monthInfo: any = null;
    if (selectedMonth && selectedYear) {
      const f = await monthFigures(selectedMonth, selectedYear);
      monthInfo = { total_days: f.total_days, working_days: f.working_days, daily_hours: f.daily, expected_hours: f.expected_hours };
      summary = summary.map((r: any) => {
        const x = f.byCode.get(r.employee_code) || emptyFigures(f.total_days, f.working_days, f.expected_hours);
        return { ...r, m_total_days: x.total_days, m_working_days: x.working_days, m_present: x.present, m_absent: x.absent, m_wfh: x.wfh, m_week_off: x.week_off, m_cl: x.cl, m_upl: x.upl, m_leave: x.leave, m_expected_hours: x.expected_hours, m_worked_hours: x.worked_hours };
      });
    }

    return jsonSuccess({
      month_info: monthInfo,
      summary,
      availableMonths: availableMonths.map(r => r.month),
      availableYears: availableYears.map(r => r.year),
      selectedMonth,
      selectedYear
    });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);

// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, parsePagination } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { currentCompanyId } from '@/lib/company';

// Transferred people are stored as dropped with an exit "Transfer to another company"; they are listed on their own.
const TRANSFERRED = "(e.status = 'dropped' AND (COALESCE(e.hr_remarks, '') LIKE 'Transferred to %' OR EXISTS (SELECT 1 FROM employee_exits x WHERE x.employee_id = e.id AND x.reason = 'Transfer to another company')))";

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'view_employees')) return jsonError('Insufficient permissions', 403);
    const { searchParams } = new URL(req.url);
    const { page, perPage, offset } = parsePagination(searchParams, 25);
    const s = searchParams.get('search') || '';
    const status = searchParams.get('status') || '';
    const department = searchParams.get('department') || '';

    // 'deleted' is a pseudo-status: soft-deleted employees live in is_deleted,
    // not the status column, and are hidden from every other filter.
    let where = status === 'deleted' ? 'WHERE e.is_deleted = 1' : 'WHERE e.is_deleted = 0';
    const params: any[] = [];
    where += ' AND e.company_id = ?'; params.push(await currentCompanyId(req, user));
    if (s.trim()) { where += ' AND (e.full_name LIKE ? OR e.emp_code LIKE ? OR e.email_id LIKE ? OR e.mobile_no LIKE ?)'; const q = `%${s.trim()}%`; params.push(q, q, q, q); }
    // All = the people who work here; Dropped and Transferred have their own lists
    if (!status) where += " AND e.status <> 'dropped'";
    else if (status === 'transferred') where += ` AND ${TRANSFERRED}`;
    else if (status !== 'deleted') { where += ' AND e.status = ?'; params.push(status); if (status === 'dropped') where += ` AND NOT ${TRANSFERRED}`; }
    // the department comes from the designation; a designation name used in two departments gives the employee both, never two rows
    if (department) { where += ' AND EXISTS (SELECT 1 FROM designations de2 JOIN departments dp2 ON de2.department_id = dp2.id WHERE de2.name = e.designation AND COALESCE(de2.is_deleted, 0) = 0 AND dp2.name = ?)'; params.push(department); }

    const countRows = await query<RowDataPacket[]>(
      `SELECT COUNT(*) as cnt
       FROM employees e
       ${where}`,
      params
    );
    const total = countRows[0].cnt;

    const rows = await query<RowDataPacket[]>(
      `SELECT e.*, ${TRANSFERRED} AS is_transferred, (SELECT GROUP_CONCAT(DISTINCT dp2.name ORDER BY dp2.name SEPARATOR ', ') FROM designations de2 JOIN departments dp2 ON de2.department_id = dp2.id WHERE de2.name = e.designation AND COALESCE(de2.is_deleted, 0) = 0) AS department
       FROM employees e
       ${where}
       ORDER BY LOWER(TRIM(e.full_name)) ASC, e.emp_code ASC LIMIT ${perPage} OFFSET ${offset}`,
      params
    );
    return jsonSuccess({ data: rows, total, page, per_page: perPage });
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const GET = withApiLog(GET_handler);

// @ts-nocheck
import { publicLeave } from '@/lib/public-id';
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const { searchParams } = new URL(req.url);
    const month = searchParams.get('month') || String(new Date().getMonth() + 1);
    const year = searchParams.get('year') || String(new Date().getFullYear());
    const rows = publicLeave(await query<RowDataPacket[]>(
      `SELECT lr.*, e.full_name as emp_full_name, e.profile_photo FROM leave_requests lr LEFT JOIN employees e ON lr.employee_id=e.id WHERE lr.start_date <= LAST_DAY(STR_TO_DATE(CONCAT(?, '-', ?, '-01'), '%Y-%m-%d')) AND lr.end_date >= STR_TO_DATE(CONCAT(?, '-', ?, '-01'), '%Y-%m-%d') AND lr.status IN ('Approved','Pending') ORDER BY lr.start_date`,
      [parseInt(year), parseInt(month), parseInt(year), parseInt(month)]
    ));
    // Employees see who is away and when - not the private reason, supporting
    // document or rejection note of somebody else's request.
    if (user.type === 'employee') {
      return jsonSuccess(rows.map(({ reason, supporting_doc, rejection_reason, reviewed_by, ...rest }) => rest));
    }
    return jsonSuccess(rows);
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const GET = withApiLog(GET_handler);

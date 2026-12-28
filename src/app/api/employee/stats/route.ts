// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { currentCompanyId } from '@/lib/company';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { getStatuses } from '@/lib/status-master';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'view_employees')) return jsonError('Insufficient permissions', 403);
    const cid = await currentCompanyId(req, user);
    const counts = await query<RowDataPacket[]>('SELECT status, COUNT(*) as cnt FROM employees WHERE is_deleted = 0 AND company_id = ? GROUP BY status', [cid]);
    const total = counts.reduce((s: number, r: any) => s + r.cnt, 0);
    // One count per status in Settings > Status Master (so new statuses show up by themselves).
    // active / pending / dropped are kept for pages that still read them.
    const by_status: Record<string, number> = {};
    for (const st of await getStatuses('employee', true)) by_status[st.code] = counts.find((r: any) => r.status === st.code)?.cnt || 0;
    const moved = await query<RowDataPacket[]>("SELECT COUNT(*) as cnt FROM employees e WHERE e.is_deleted = 0 AND e.company_id = ? AND e.status = 'dropped' AND (COALESCE(e.hr_remarks, '') LIKE 'Transferred to %' OR EXISTS (SELECT 1 FROM employee_exits x WHERE x.employee_id = e.id AND x.reason = 'Transfer to another company'))", [cid]);
    const transferred = Number(moved[0].cnt) || 0;
    const current = Number(total) - (by_status['dropped'] || 0);
    by_status['dropped'] = Math.max(0, (by_status['dropped'] || 0) - transferred);
    const active = by_status['active'] || 0;
    const pending = by_status['pending'] || 0;
    const dropped = by_status['dropped'] || 0;
    const newThis = await query<RowDataPacket[]>("SELECT COUNT(*) as cnt FROM employees WHERE is_deleted = 0 AND created_on >= DATE_SUB(CURDATE(), INTERVAL 30 DAY) AND company_id = ?", [cid]);
    const newThisMonth = newThis[0].cnt;
    // growth of the team over the last 30 days: people added, against the team size before them
    const before = Number(total) - Number(newThisMonth);
    const growthPct = before > 0 ? (Number(newThisMonth) / before * 100).toFixed(1) : '0.0';
    return jsonSuccess({ total, current, transferred, by_status, active, pending, dropped, new_this_month: newThisMonth, growth_pct: growthPct });
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const GET = withApiLog(GET_handler);

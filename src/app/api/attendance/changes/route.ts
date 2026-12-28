// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, requireRole } from '@/lib/utils';
import { changesForMonth } from '@/lib/attendance-changes';

// What the days of a month looked like before they were changed by hand: { "EMP|2026-12-03": [ {from, to, by, at, reason, source} ] }
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!requireRole(user, ['HR'])) return jsonError('Insufficient permissions', 403);
    const sp = new URL(req.url).searchParams;
    const month = parseInt(sp.get('month') || '') || new Date().getMonth() + 1;
    const year = parseInt(sp.get('year') || '') || new Date().getFullYear();
    return jsonSuccess({ changes: await changesForMonth(month, year, sp.get('emp_code') || undefined) });
  } catch (e: any) { return jsonError(e, 500); }
}
export const GET = withApiLog(GET_handler);

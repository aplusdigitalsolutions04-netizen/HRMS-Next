// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, uuidv4, now, hashPassword, splitEmails, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { currentCompanyId } from '@/lib/company';
import { hashPassword as hp } from '@/lib/auth';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'approve_employee')) return jsonError('Insufficient permissions', 403);
    const rows = await query<RowDataPacket[]>('SELECT * FROM employees WHERE status = ? AND is_deleted = 0 AND company_id = ? ORDER BY created_on DESC', ['pending', await currentCompanyId(req, user)]);
    return jsonSuccess(rows);
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const GET = withApiLog(GET_handler);

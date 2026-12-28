// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { hasAllCompaniesAccess } from '@/lib/company';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';

async function PUT_handler(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'manage_companies')) return jsonError('You do not have permission to change a company', 403);
    const { id } = await ctx.params;
    if (!hasAllCompaniesAccess(user) && (await query<RowDataPacket[]>('SELECT 1 FROM user_companies WHERE user_id = ? AND company_id = ?', [user.id, id])).length === 0) return jsonError('You do not have access to this company', 403);
    const cur = (await query<RowDataPacket[]>('SELECT * FROM companies WHERE id = ?', [id]))[0];
    if (!cur) return jsonError('Company not found', 404);
    const b = await req.json();
    const name = b.name === undefined ? cur.name : String(b.name).trim();
    const code = b.code === undefined ? cur.code : (String(b.code).trim().toUpperCase() || null);
    const active = b.is_active === undefined ? cur.is_active : (b.is_active ? 1 : 0);
    if (!name) return jsonError('Please enter the company name', 422);
    if (code && !/^[A-Z0-9]{1,20}$/.test(code)) return jsonError('The short code can have letters and numbers only', 422);
    if ((await query<RowDataPacket[]>('SELECT 1 FROM companies WHERE LOWER(name) = LOWER(?) AND id <> ?', [name, id])).length) return jsonError('A company with this name already exists', 409);
    if (!active && cur.is_active) {
      const act = Number((await query<RowDataPacket[]>('SELECT COUNT(*) n FROM companies WHERE is_active = 1 AND id <> ?', [id]))[0].n);
      if (act === 0) return jsonError('At least one company must stay active', 409);
      const emp = Number((await query<RowDataPacket[]>("/*all-companies*/ SELECT COUNT(*) n FROM employees WHERE company_id = ? AND LOWER(COALESCE(status,'')) = 'active'", [id]))[0].n);
      if (emp > 0) return jsonError(`${emp} active employee(s) still belong to this company. Move them to another company first`, 409);
    }
    await execute('UPDATE companies SET name = ?, code = ?, is_active = ? WHERE id = ?', [name, code, active, id]);
    return jsonSuccess({ message: 'Company saved' });
  } catch (e: any) { return jsonError(e, 500); }
}
export const PUT = withApiLog(PUT_handler);

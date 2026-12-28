// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { allCompanies, companiesFor, currentCompanyId, hasAllCompaniesAccess, copyMasters, copySettings } from '@/lib/company';
import { RowDataPacket } from 'mysql2';

// GET: the companies this person may work in, and the current one (for the header switcher).
// ?all=1 (Company Master): the companies the person may manage, inactive ones too, with their people counts.
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const url = new URL(req.url);
    if (url.searchParams.get('all') === '1') {
      if (!checkPermission(user, 'manage_companies')) return jsonError('You do not have permission to manage companies', 403);
      const rows = await query<RowDataPacket[]>(
        `/*all-companies*/ SELECT c.id, c.name, c.code, c.is_active, (SELECT COUNT(*) FROM employees e WHERE e.company_id = c.id AND e.is_deleted = 0) AS employees,
                (SELECT COUNT(*) FROM user_companies u WHERE u.company_id = c.id) AS logins
           FROM companies c
          ${hasAllCompaniesAccess(user) ? '' : 'WHERE c.id IN (SELECT company_id FROM user_companies WHERE user_id = ?)'}
          ORDER BY c.sort_order, c.name`, hasAllCompaniesAccess(user) ? [] : [user.id]);
      return jsonSuccess({ companies: rows });
    }
    const list = await companiesFor(user);
    const cur = await currentCompanyId(req, user);
    const th = (await query<RowDataPacket[]>('SELECT theme_color FROM company_settings WHERE company_id = ? LIMIT 1', [cur]).catch(() => []))[0];
    return jsonSuccess({ companies: list, current: cur, theme: th?.theme_color || '', multiple: (await allCompanies(true)).length > 1 });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'manage_companies')) return jsonError('You do not have permission to add companies', 403);
    const b = await req.json();
    const name = String(b.name || '').trim(), code = String(b.code || '').trim().toUpperCase() || null;
    if (!name) return jsonError('Please enter the company name', 422);
    if (name.length > 150) return jsonError('The company name is too long (150 characters at most)', 422);
    if (code && !/^[A-Z0-9]{1,20}$/.test(code)) return jsonError('The short code can have letters and numbers only', 422);
    if ((await query<RowDataPacket[]>('SELECT 1 FROM companies WHERE LOWER(name) = LOWER(?)', [name])).length) return jsonError('A company with this name already exists', 409);
    const id = randomUUID();
    await execute('INSERT INTO companies (id, name, code, is_active, sort_order, created_at) VALUES (?,?,?,1,(SELECT COALESCE(MAX(s.sort_order),0)+1 FROM (SELECT sort_order FROM companies) s),NOW())', [id, name, code]);
    // its own company settings row (name filled in), so Settings → Company opens for the new company
    await execute('INSERT INTO company_settings (company_name, company_id, updated_on) VALUES (?,?,NOW())', [name, id]).catch(() => {});
    await copyMasters(id);
    await copySettings(id);
    // a login without all-companies access needs a row before it can switch into the company it just made
    if (!hasAllCompaniesAccess(user)) await execute('INSERT INTO user_companies (user_id, company_id, is_default) VALUES (?,?,0)', [user.id, id]);
    return jsonSuccess({ id, message: 'Company added' }, 201);
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, now, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const rows = await query<RowDataPacket[]>('SELECT * FROM company_settings LIMIT 1');
    return jsonSuccess(rows[0] || {});
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'settings_company')) return jsonError('Insufficient permissions', 403);
    const body = await req.json();
    const existing = await query<RowDataPacket[]>('SELECT id FROM company_settings LIMIT 1');
    const t = now();
    if (existing.length > 0) {
      await execute('UPDATE company_settings SET company_name=?, company_address=?, office_address=?, hr_contact_name=?, hr_contact_phone=?, company_email=?, company_phone=?, company_website=?, company_logo=?, updated_on=? WHERE id=?',
        [body.company_name||'', body.company_address||'', body.office_address||'', body.hr_contact_name||'', body.hr_contact_phone||'', body.company_email||'', body.company_phone||'', body.company_website||'', body.company_logo||'', t, existing[0].id]);
    } else {
      await execute('INSERT INTO company_settings (company_name, company_address, office_address, hr_contact_name, hr_contact_phone, company_email, company_phone, company_website, company_logo, updated_on) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [body.company_name||'', body.company_address||'', body.office_address||'', body.hr_contact_name||'', body.hr_contact_phone||'', body.company_email||'', body.company_phone||'', body.company_website||'', body.company_logo||'', t]);
    }
    return jsonSuccess({ message: 'Company settings saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

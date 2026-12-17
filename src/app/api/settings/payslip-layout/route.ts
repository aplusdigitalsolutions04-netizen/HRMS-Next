// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';
import { getPayslipLayout, mergeLayout, defaultLayout, SECTIONS, SHEET_FIELDS, BUILTIN_SOURCES, LAYOUT_KEY } from '@/lib/payslip-layout';

// Masters > Payslip Layout: which lines the payslip shows, in what order and under what name; a new line can be linked to any column of the Salary Sheet.
//   GET  -> { layout, sections, sheet_fields, builtin }        PUT { layout: [...] } -> save        POST { action: 'reset' } -> back to the standard payslip
const can = (u: any) => u && u.type === 'admin' && (checkPermission(u, 'generate_payslips') || u.role === 'ADMIN');

async function put(value: string) {
  const r = await query<RowDataPacket[]>('SELECT id FROM system_settings WHERE setting_key = ?', [LAYOUT_KEY]);
  if (r.length > 0) await execute('UPDATE system_settings SET setting_value = ?, updated_on = NOW() WHERE setting_key = ?', [value, LAYOUT_KEY]);
  else await execute('INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES (?,?,NOW())', [LAYOUT_KEY, value]);
}

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin' || !checkPermission(user, 'view_payroll')) return jsonError('Insufficient permissions', 403);
    return jsonSuccess({ layout: await getPayslipLayout(), sections: SECTIONS, sheet_fields: SHEET_FIELDS, builtin: BUILTIN_SOURCES, can_edit: !!can(user) });
  } catch (e: any) { return jsonError(e, 500); }
}

async function PUT_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!can(user)) return jsonError('Insufficient permissions', 403);
    const b = await req.json();
    if (!Array.isArray(b.layout) || b.layout.length === 0 || b.layout.length > 80) return jsonError('The payslip layout is not valid', 422);
    const layout = mergeLayout(b.layout);
    if (!layout.some(l => l.show)) return jsonError('Show at least one line on the payslip', 422);
    await put(JSON.stringify(layout));
    await auditFrom(user, 'payslip_layout_changed', 'settings', 'payslip_layout', { lines: layout.length, shown: layout.filter(l => l.show).length });
    return jsonSuccess({ message: 'Saved', layout });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!can(user)) return jsonError('Insufficient permissions', 403);
    const b = await req.json().catch(() => ({}));
    if (b.action !== 'reset') return jsonError('Unknown action', 422);
    await put('');
    await auditFrom(user, 'payslip_layout_reset', 'settings', 'payslip_layout', null);
    return jsonSuccess({ message: 'The payslip is back to the standard layout', layout: defaultLayout() });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const PUT = withApiLog(PUT_handler);
export const POST = withApiLog(POST_handler);

// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, now, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return new Response(JSON.stringify({ detail: 'Insufficient permissions' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    const rows = await query<RowDataPacket[]>('SELECT setting_key, setting_value FROM system_settings');
    const settings: Record<string, string> = {};
    // Never expose credentials to every logged-in user.
    for (const r of rows) if (!/password|secret|token/i.test(r.setting_key)) settings[r.setting_key] = r.setting_value;
    return jsonSuccess(settings);
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return new Response(JSON.stringify({ detail: 'Insufficient permissions' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    if (!checkPermission(user, 'settings_communication')) return jsonError('Insufficient permissions', 403);
    const body = await req.json();
    const items = Array.isArray(body) ? body : [body];
    const t = now();

    // the attendance hour rules and the correction cut-off are changed only by people who were given that power (Role Management)
    const RULE_PERM: Record<string, string> = { attendance_full_day_hours: 'set_attendance_hours', attendance_half_day_hours: 'set_attendance_hours', correction_cutoff_time: 'set_correction_cutoff' };
    for (const item of items) {
      const need = item && RULE_PERM[item.setting_key];
      if (!need || checkPermission(user, need)) continue;
      const cur = await query<RowDataPacket[]>('SELECT setting_value FROM system_settings WHERE setting_key=?', [item.setting_key]);
      const was = cur.length ? String(cur[0].setting_value ?? '') : '';
      const next = item.setting_value === undefined || item.setting_value === null ? '' : String(item.setting_value);
      const same = was === next || (!cur.length && (next === '' || (item.setting_key === 'correction_cutoff_time' ? next === '20:00' : item.setting_key === 'attendance_full_day_hours' ? next === '8.5' : next === '4.5')));
      if (!same) return jsonError(`You do not have the permission to change ${item.setting_key === 'correction_cutoff_time' ? 'the correction cut-off time' : 'the Full / Half day hours'}.`, 403);
    }

    for (const item of items) {
      if (!item || !item.setting_key) continue;
      const value = item.setting_value === undefined || item.setting_value === null ? '' : String(item.setting_value);
      const existing = await query<RowDataPacket[]>('SELECT id FROM system_settings WHERE setting_key=?', [item.setting_key]);
      if (existing.length > 0) {
        await execute('UPDATE system_settings SET setting_value=?, updated_on=? WHERE setting_key=?', [value, t, item.setting_key]);
      } else {
        await execute('INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES (?,?,?)', [item.setting_key, value, t]);
      }
    }

    // keys that were saved (values only when they are short and not secret)
    const shown: Record<string, any> = {};
    for (const item of items) { if (item && item.setting_key) shown[item.setting_key] = /pass|secret|key|token/i.test(item.setting_key) || String(item.setting_value ?? '').length > 60 ? '(changed)' : item.setting_value; }
    await auditFrom(user, 'settings_changed', 'settings', 'system', shown);
    return jsonSuccess({ message: 'System settings saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

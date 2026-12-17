// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, uuidv4 } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { getCorrectionTypes, ensureCorrectionTypes } from '@/lib/correction-types';
import { auditFrom } from '@/lib/audit';

// Masters > Correction Types: the kinds of correction an employee can ask for. Everybody signed in can read the list (the form needs it);
// adding, renaming, switching on/off and deleting need the permission "Manage Correction Types".
async function writer(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return { err: jsonError('Not authenticated', 401) };
  if (user.type === 'employee' || !checkPermission(user, 'manage_correction_types')) return { err: jsonError('Insufficient permissions', 403) };
  return { user };
}
const cleanName = (v: any) => String(v || '').trim().replace(/\s+/g, ' ');

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const all = new URL(req.url).searchParams.get('all') === '1' && user.type !== 'employee';
    const types = await getCorrectionTypes(!all);
    let used: Record<string, number> = {};
    if (all) {
      const u = await query<RowDataPacket[]>('SELECT request_type, COUNT(*) AS c FROM attendance_regularizations GROUP BY request_type');
      used = Object.fromEntries(u.map(r => [r.request_type, Number(r.c)]));
    }
    return jsonSuccess({ types: types.map(t => ({ ...t, used: used[t.name] || 0 })), can_edit: user.type !== 'employee' && checkPermission(user, 'manage_correction_types') });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const w = await writer(req); if (w.err) return w.err;
    await ensureCorrectionTypes();
    const b = await req.json();
    const name = cleanName(b.name), mode = b.mode === 'single' ? 'single' : 'both', label = cleanName(b.time_label);
    if (name.length < 2 || name.length > 60) return jsonError('Give the type a name (2 to 60 letters)', 422);
    if (mode === 'single' && !label) return jsonError('Say what the one time is called, for example "Left at"', 422);
    const dup = await query<RowDataPacket[]>('SELECT id FROM correction_types WHERE LOWER(name) = LOWER(?)', [name]);
    if (dup.length) return jsonError('A type with this name already exists', 409);
    const max = await query<RowDataPacket[]>('SELECT COALESCE(MAX(sort_order), 0) AS m FROM correction_types');
    await execute('INSERT INTO correction_types (id, name, mode, time_label, is_system, is_active, sort_order) VALUES (?,?,?,?,0,1,?)', [uuidv4(), name, mode, mode === 'single' ? label.slice(0, 40) : '', Number(max[0].m) + 1]);
    await auditFrom(w.user, 'correction_type_added', 'settings', name, { mode });
    return jsonSuccess({ message: 'Added' });
  } catch (e: any) { return jsonError(e, 500); }
}

// { id, name?, time_label?, is_active? } - the name of a built-in type stays; the new name of a custom type is carried to its old requests
async function PUT_handler(req: NextRequest) {
  try {
    const w = await writer(req); if (w.err) return w.err;
    await ensureCorrectionTypes();
    const b = await req.json();
    const cur = (await query<RowDataPacket[]>('SELECT * FROM correction_types WHERE id = ?', [String(b.id || '')]))[0];
    if (!cur) return jsonError('Type not found', 404);
    let name = cur.name, label = cur.time_label, active = Number(cur.is_active);
    if (b.name !== undefined && cleanName(b.name) !== cur.name) {
      if (Number(cur.is_system)) return jsonError('The name of a built-in type cannot be changed', 422);
      name = cleanName(b.name);
      if (name.length < 2 || name.length > 60) return jsonError('Give the type a name (2 to 60 letters)', 422);
      const dup = await query<RowDataPacket[]>('SELECT id FROM correction_types WHERE LOWER(name) = LOWER(?) AND id <> ?', [name, cur.id]);
      if (dup.length) return jsonError('A type with this name already exists', 409);
    }
    if (b.time_label !== undefined && cur.mode === 'single') { label = cleanName(b.time_label).slice(0, 40); if (!label) return jsonError('Say what the one time is called', 422); }
    if (b.is_active !== undefined) {
      active = b.is_active ? 1 : 0;
      if (!active) {
        const others = await query<RowDataPacket[]>('SELECT COUNT(*) AS c FROM correction_types WHERE is_active = 1 AND id <> ?', [cur.id]);
        if (Number(others[0].c) === 0) return jsonError('At least one type must stay switched on', 422);
      }
    }
    await execute('UPDATE correction_types SET name = ?, time_label = ?, is_active = ? WHERE id = ?', [name, label, active, cur.id]);
    if (name !== cur.name) await execute('UPDATE attendance_regularizations SET request_type = ? WHERE request_type = ?', [name, cur.name]);
    await auditFrom(w.user, 'correction_type_changed', 'settings', name, { active });
    return jsonSuccess({ message: 'Saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

async function DELETE_handler(req: NextRequest) {
  try {
    const w = await writer(req); if (w.err) return w.err;
    await ensureCorrectionTypes();
    const id = new URL(req.url).searchParams.get('id') || '';
    const cur = (await query<RowDataPacket[]>('SELECT * FROM correction_types WHERE id = ?', [id]))[0];
    if (!cur) return jsonError('Type not found', 404);
    if (Number(cur.is_system)) return jsonError('A built-in type cannot be deleted; switch it off instead', 422);
    const used = await query<RowDataPacket[]>('SELECT COUNT(*) AS c FROM attendance_regularizations WHERE request_type = ?', [cur.name]);
    if (Number(used[0].c) > 0) return jsonError('Requests were already made with this type. Switch it off instead of deleting it.', 409);
    await execute('DELETE FROM correction_types WHERE id = ?', [id]);
    await auditFrom(w.user, 'correction_type_deleted', 'settings', cur.name, {});
    return jsonSuccess({ message: 'Deleted' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);
export const PUT = withApiLog(PUT_handler);
export const DELETE = withApiLog(DELETE_handler);

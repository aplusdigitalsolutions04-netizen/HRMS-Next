// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, uuidv4 } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { ensureUnlockTable } from '@/lib/attendance-rules';

// HR re-opens a month for correction requests after its cut-off: for everybody (emp_code = '') or for one employee, until a date and time.
async function guard(req: NextRequest, write = false) {
  const user = await getAuthUser(req);
  if (!user) return { err: jsonError('Not authenticated', 401) };
  if (user.type === 'employee') return { err: jsonError('Insufficient permissions', 403) };
  // seeing the list: anybody who handles corrections; re-opening or closing a month: the "Re-open a Closed Month" permission
  const ok = write ? checkPermission(user, 'reopen_corrections') : (checkPermission(user, 'reopen_corrections') || checkPermission(user, 'approve_regularization') || checkPermission(user, 'view_attendance'));
  if (!ok) return { err: jsonError('Insufficient permissions', 403) };
  return { user };
}
const p2 = (n: number) => String(n).padStart(2, '0');
const fmt = (v: any) => { const d = new Date(v); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`; };

async function GET_handler(req: NextRequest) {
  try {
    const g = await guard(req); if (g.err) return g.err;
    await ensureUnlockTable();
    const rows = await query<RowDataPacket[]>('SELECT id, ym, emp_code, until_at, note, created_by, created_at FROM correction_unlocks ORDER BY created_at DESC LIMIT 200');
    const codes = [...new Set(rows.map(r => r.emp_code).filter(Boolean))];
    const emps = codes.length ? await query<RowDataPacket[]>(`SELECT emp_code, full_name FROM employees WHERE emp_code IN (${codes.map(() => '?').join(',')})`, codes) : [];
    const nm = new Map(emps.map(e => [e.emp_code, e.full_name]));
    const now = Date.now();
    return jsonSuccess({ unlocks: rows.map(r => ({ id: r.id, ym: r.ym, emp_code: r.emp_code, employee_name: r.emp_code ? nm.get(r.emp_code) || r.emp_code : 'All employees', until_at: fmt(r.until_at), active: new Date(r.until_at).getTime() >= now, note: r.note, created_by: r.created_by })) });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const g = await guard(req, true); if (g.err) return g.err;
    await ensureUnlockTable();
    const b = await req.json();
    const ym = String(b.ym || ''), emp = String(b.emp_code || '').trim(), until = String(b.until_at || ''), note = String(b.note || '').trim().slice(0, 250);
    if (!/^\d{4}-\d{2}$/.test(ym)) return jsonError('Pick the month', 422);
    const u = new Date(until);
    if (!until || isNaN(u.getTime())) return jsonError('Pick the date and time until which corrections stay open', 422);
    if (u.getTime() <= Date.now()) return jsonError('The end time must be in the future', 422);
    if (emp) { const e = await query<RowDataPacket[]>('SELECT id FROM employees WHERE emp_code = ?', [emp]); if (!e.length) return jsonError('Employee not found', 404); }
    await execute('INSERT INTO correction_unlocks (id, ym, emp_code, until_at, note, created_by) VALUES (?,?,?,?,?,?)', [uuidv4(), ym, emp, u, note || null, g.user.email || String(g.user.id)]);
    return jsonSuccess({ message: 'Corrections re-opened' });
  } catch (e: any) { return jsonError(e, 500); }
}

async function DELETE_handler(req: NextRequest) {
  try {
    const g = await guard(req, true); if (g.err) return g.err;
    await ensureUnlockTable();
    const id = new URL(req.url).searchParams.get('id') || '';
    await execute('DELETE FROM correction_unlocks WHERE id = ?', [id]);
    return jsonSuccess({ message: 'Removed' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);
export const DELETE = withApiLog(DELETE_handler);

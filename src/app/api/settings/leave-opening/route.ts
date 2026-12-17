// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, now } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { employeeCodes, inList } from '@/lib/status-master';
import { auditFrom } from '@/lib/audit';
import { getLeaveYearStart, fyOf, fyLabel, getOpening, ensureOpeningTable } from '@/lib/leave-year';

// Masters > Leave Year & Opening Balance. HR sets the month the leave year starts in, and for each employee what was already used or
// carried in before the portal was started: Casual Leave taken so far this year, and the Earned Leave balance.
async function guard(req: NextRequest, write: boolean) {
  const user = await getAuthUser(req);
  if (!user) return { err: jsonError('Not authenticated', 401) };
  if (user.type === 'employee') return { err: jsonError('Insufficient permissions', 403) };
  const ok = checkPermission(user, 'manage_leave_opening') || (!write && (checkPermission(user, 'view_leave') || checkPermission(user, 'approve_leave')));
  if (!ok) return { err: jsonError('Insufficient permissions', 403) };
  return { user };
}
const num = (v: any) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 366 ? Math.round(n * 100) / 100 : NaN; };

async function GET_handler(req: NextRequest) {
  try {
    const g = await guard(req, false); if (g.err) return g.err;
    const start = await getLeaveYearStart();
    const d = new Date();
    const cur = fyOf(d.getFullYear(), d.getMonth() + 1, start);
    const q = Number(new URL(req.url).searchParams.get('fy'));
    const fy = q >= 2000 && q <= 2100 ? q : cur;
    const working = inList(await employeeCodes('is_working'));
    const emps = await query<RowDataPacket[]>(`SELECT emp_code, full_name, DATE_FORMAT(date_of_joining, '%Y-%m-%d') AS joined FROM employees WHERE status IN ${working.sql} AND is_deleted = 0 ORDER BY emp_code`, working.params);
    const op = await getOpening(fy);
    await ensureOpeningTable();
    const notes = await query<RowDataPacket[]>('SELECT emp_code, note FROM leave_opening_balances WHERE fy = ?', [fy]);
    const nm = new Map(notes.map(n => [String(n.emp_code), n.note || '']));
    return jsonSuccess({
      start_month: start, fy, current_fy: cur, fy_label: fyLabel(fy, start),
      years: [cur - 1, cur, cur + 1].map(y => ({ fy: y, label: fyLabel(y, start) })),
      employees: emps.map(e => ({ emp_code: e.emp_code, full_name: e.full_name, joined: e.joined, cl_used: op.get(String(e.emp_code))?.cl_used ?? 0, el_balance: op.get(String(e.emp_code))?.el_balance ?? 0, note: nm.get(String(e.emp_code)) || '' })),
      can_edit: checkPermission(g.user, 'manage_leave_opening'),
    });
  } catch (e: any) { return jsonError(e, 500); }
}

// { start_month?: 1-12, fy: 2026, rows: [{ emp_code, cl_used, el_balance, note }] }
async function PUT_handler(req: NextRequest) {
  try {
    const g = await guard(req, true); if (g.err) return g.err;
    const b = await req.json();
    // validate everything first, write afterwards
    let startMonth: number | null = null;
    if (b.start_month !== undefined && b.start_month !== null && b.start_month !== '') {
      startMonth = Math.floor(Number(b.start_month));
      if (!(startMonth >= 1 && startMonth <= 12)) return jsonError('Pick the month the leave year starts in', 422);
    }
    const fy = Math.floor(Number(b.fy));
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (rows.length && !(fy >= 2000 && fy <= 2100)) return jsonError('Pick the leave year', 422);
    const clean: { code: string; cl: number; el: number; note: string }[] = [];
    for (const r of rows) {
      const code = String(r.emp_code || '').trim();
      if (!code) continue;
      const cl = num(r.cl_used === '' || r.cl_used == null ? 0 : r.cl_used), el = num(r.el_balance === '' || r.el_balance == null ? 0 : r.el_balance);
      if (Number.isNaN(cl) || Number.isNaN(el)) return jsonError(`Employee ${code}: the days must be a number from 0 to 366`, 422);
      clean.push({ code, cl, el, note: String(r.note || '').trim().slice(0, 250) });
    }
    if (clean.length) {
      const found = await query<RowDataPacket[]>(`SELECT emp_code FROM employees WHERE emp_code IN (${clean.map(() => '?').join(',')})`, clean.map(c => c.code));
      const ok = new Set(found.map(f => String(f.emp_code)));
      const bad = clean.find(c => !ok.has(c.code));
      if (bad) return jsonError(`Employee ${bad.code} was not found`, 404);
    }
    await ensureOpeningTable();
    if (startMonth !== null) {
      const t = now();
      const ex = await query<RowDataPacket[]>("SELECT id FROM system_settings WHERE setting_key = 'leave_year_start_month'");
      if (ex.length) await execute("UPDATE system_settings SET setting_value = ?, updated_on = ? WHERE setting_key = 'leave_year_start_month'", [String(startMonth), t]);
      else await execute("INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES ('leave_year_start_month', ?, ?)", [String(startMonth), t]);
    }
    for (const c of clean) {
      if (c.cl === 0 && c.el === 0 && !c.note) { await execute('DELETE FROM leave_opening_balances WHERE emp_code = ? AND fy = ?', [c.code, fy]); continue; }
      await execute(
        'INSERT INTO leave_opening_balances (emp_code, fy, cl_used, el_balance, note, updated_by) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE cl_used = VALUES(cl_used), el_balance = VALUES(el_balance), note = VALUES(note), updated_by = VALUES(updated_by)',
        [c.code, fy, c.cl, c.el, c.note || null, g.user.email || String(g.user.id)]
      );
    }
    await auditFrom(g.user, 'leave_opening_saved', 'settings', 'leave-opening', { start_month: startMonth, fy, rows: clean.length });
    return jsonSuccess({ message: 'Saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const PUT = withApiLog(PUT_handler);

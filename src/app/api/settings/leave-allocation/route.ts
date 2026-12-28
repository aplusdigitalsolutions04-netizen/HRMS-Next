// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { getStatuses, clearStatusCache } from '@/lib/status-master';
import { getClRules, getClQuotas, ensureClQuotaTable, rebalanceAllLeaves } from '@/lib/leave-attendance';
import { getLeaveCodes, getLeaveAllocOrder, LEAVE_CODE_KEYS } from '@/lib/leave-codes';
import { auditFrom } from '@/lib/audit';

// Masters > Leave Allocation: which leave a leave day is given and when.
//   order      'date' (the earliest leave day of the year gets the paid leave) or 'approval' (the leave approved first gets it)
//   codes      the attendance statuses of the paid leave, its half day and the unpaid leave (picked from Status Master)
//   rules      Casual Leave: days a month / a year, from which month of service, most per leave, carry forward, half day, sandwich days
//   GET  -> the values and the statuses that can be picked        PUT -> save        POST { action: 'rebalance' } -> put the saved leave in date order
const can = (u: any) => u && u.type === 'admin' && (checkPermission(u, 'upload_attendance') || u.role === 'ADMIN');

async function put(key: string, value: string) {
  const r = await query<RowDataPacket[]>('SELECT id FROM system_settings WHERE setting_key = ?', [key]);
  if (r.length > 0) await execute('UPDATE system_settings SET setting_value = ?, updated_on = NOW() WHERE setting_key = ?', [value, key]);
  else await execute('INSERT INTO system_settings (setting_key, setting_value, updated_on) VALUES (?,?,NOW())', [key, value]);
}

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return jsonError('Insufficient permissions', 403);
    const statuses = (await getStatuses('attendance', false)).map(s => ({ code: s.code, label: s.label, color: s.color, behavior: s.behavior, unpaid_weight: s.unpaid_weight, present_weight: s.present_weight }));
    const quotas = await getClQuotas();
    const employees = await query<RowDataPacket[]>("SELECT emp_code, full_name, status FROM employees WHERE is_deleted = 0 AND status <> 'dropped' ORDER BY full_name");
    return jsonSuccess({ employees: employees.map(e => ({ emp_code: e.emp_code, full_name: e.full_name })), quotas: employees.filter(e => quotas.has(String(e.emp_code))).map(e => ({ emp_code: e.emp_code, full_name: e.full_name, ...quotas.get(String(e.emp_code)) })), order: await getLeaveAllocOrder(), codes: await getLeaveCodes(), rules: await getClRules(), statuses, can_edit: !!can(user) });
  } catch (e: any) { return jsonError(e, 500); }
}

async function PUT_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!can(user)) return jsonError('Insufficient permissions', 403);
    const b = await req.json();
    // everything is checked first and written after, so a refused save changes nothing
    const writes: [string, string][] = [];
    const num = (v: any, lo: number, hi: number, name: string) => { const n = Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be between ${lo} and ${hi}`); return String(n); };
    try {
      if (b.order !== undefined) {
        if (!['date', 'approval'].includes(b.order)) throw new Error('Pick how the paid leave is given');
        writes.push(['leave_alloc_order', b.order]);
      }
      if (b.codes) {
        const known = new Set((await getStatuses('attendance', true)).map(s => s.code));
        const cur = await getLeaveCodes();
        const next = { ...cur };
        for (const k of ['paid', 'paidHalf', 'unpaid']) {
          const v = String(b.codes[k] || '').trim();
          if (!v) continue;
          if (!known.has(v)) throw new Error(`"${v}" is not a status in the Status Master`);
          next[k] = v;
        }
        if (next.paid === next.unpaid) throw new Error('The paid and the unpaid leave need different statuses');
        if (next.paidHalf === next.unpaid || next.paidHalf === next.paid) throw new Error('The half day needs a status of its own');
        for (const k of ['paid', 'paidHalf', 'unpaid']) if (next[k] !== cur[k]) writes.push([LEAVE_CODE_KEYS[k], next[k]]);
      }
      if (b.rules) {
        const r = b.rules;
        if (r.monthly !== undefined) writes.push(['cl_monthly_days', num(r.monthly, 0, 31, 'Days a month')]);
        if (r.yearly !== undefined) writes.push(['cl_yearly_days', num(r.yearly, 0, 366, 'Days a year')]);
        if (r.afterMonths !== undefined) writes.push(['cl_after_months', num(r.afterMonths, 0, 60, 'Months from joining')]);
        if (r.maxPerLeave !== undefined) writes.push(['cl_max_per_leave', num(r.maxPerLeave, 0, 366, 'Most days one leave can use')]);
        if (r.countFrom !== undefined) {
          const v = String(r.countFrom || '').trim();
          if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T00:00:00').getTime()))) throw new Error('Pick a valid date to count leave from');
          writes.push(['leave_count_from', v]);
        }
        if (r.carry !== undefined) writes.push(['cl_carry_forward', r.carry ? '1' : '0']);
        if (r.halfRule !== undefined) writes.push(['cl_half_day_rule', r.halfRule === 'unpaid' ? 'unpaid' : 'cl']);
        if (r.sandwichUsesCl !== undefined) writes.push(['cl_sandwich_uses_cl', r.sandwichUsesCl ? '1' : '0']);
      }
    } catch (e: any) { return jsonError(e.message, 422); }
    for (const [k, v] of writes) await put(k, v);
    clearStatusCache();
    await auditFrom(user, 'leave_allocation_changed', 'settings', 'leave_allocation', { order: b.order, codes: b.codes, rules: b.rules });
    return jsonSuccess({ message: 'Saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!can(user)) return jsonError('Insufficient permissions', 403);
    const b = await req.json().catch(() => ({}));
    if (b.action === 'quota') {
      const code = String(b.emp_code || '').trim();
      if (!(await query<RowDataPacket[]>('SELECT emp_code FROM employees WHERE emp_code = ? AND is_deleted = 0', [code])).length) return jsonError('Pick an employee', 422);
      const val = (v: any, hi: number) => { if (v === '' || v === null || v === undefined) return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= hi ? n : NaN; };
      const monthly = val(b.monthly, 31), yearly = val(b.yearly, 366);
      if (Number.isNaN(monthly)) return jsonError('Days a month must be between 0 and 31', 422);
      if (Number.isNaN(yearly)) return jsonError('Days a year must be between 0 and 366', 422);
      await ensureClQuotaTable();
      if (monthly === null && yearly === null) await execute('DELETE FROM employee_cl_quota WHERE emp_code = ?', [code]);
      else await execute('INSERT INTO employee_cl_quota (emp_code, monthly, yearly, updated_by, updated_at) VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE monthly = VALUES(monthly), yearly = VALUES(yearly), updated_by = VALUES(updated_by), updated_at = NOW()', [code, monthly, yearly, user.email || String(user.id)]);
      await auditFrom(user, 'leave_allocation_changed', 'settings', 'leave_allocation', { emp_code: code, monthly, yearly });
      return jsonSuccess({ message: monthly === null && yearly === null ? 'The company rule applies again' : 'Saved' });
    }
    if (b.action !== 'rebalance') return jsonError('Unknown action', 422);
    const year = b.year ? parseInt(b.year) : undefined;
    const r = await rebalanceAllLeaves(user.email || String(user.id), year);
    await auditFrom(user, 'leave_allocation_applied', 'settings', 'leave_allocation', { year: year || 'all', ...r });
    return jsonSuccess({ ...r, message: r.days_changed ? `${r.days_changed} leave day${r.days_changed > 1 ? 's' : ''} of ${r.employees} employee${r.employees > 1 ? 's' : ''} were changed.` : 'Every leave was already in the right order. Nothing changed.' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const PUT = withApiLog(PUT_handler);
export const POST = withApiLog(POST_handler);

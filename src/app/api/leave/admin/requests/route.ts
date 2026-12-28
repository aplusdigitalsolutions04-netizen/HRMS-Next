// @ts-nocheck
import { publicLeave } from '@/lib/public-id';
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, parsePagination } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { departmentsByDesignation, deptOf } from '@/lib/emp-dept';
import { stepIndex, stepView, roleNameMap } from '@/lib/approvalEngine';

// Leave requests for HR: every request, each with the stage it is at (with_manager, manager_name), so the list always matches the counts
// above it. A request that still waits for the reporting manager is shown as "With the manager" and cannot be decided here.
// The tables are read one by one and put together here (not with JOINs), so a difference in the text rules (collation) between
// the tables of an older and a newer database can never make this page fail or show nothing.
const clean = (v: any) => String(v ?? '').trim();
const p2 = (n: number) => String(n).padStart(2, '0');
const day = (v: any) => (v instanceof Date ? `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}` : clean(v).slice(0, 10));

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return new Response(JSON.stringify({ detail: 'Insufficient permissions' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    if (!checkPermission(user, 'view_leave')) return jsonError('Insufficient permissions', 403);
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status') || '';
    const type = searchParams.get('type') || '';
    const dateFrom = searchParams.get('date_from') || '';
    const dateTo = searchParams.get('date_to') || '';
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    const { page, perPage, offset } = parsePagination(searchParams, 20, 500);
    const empQ = clean(searchParams.get('emp_code'));

    const reqs = publicLeave(await query<RowDataPacket[]>('SELECT * FROM leave_requests ORDER BY applied_on DESC LIMIT 3000'));
    const ids = [...new Set(reqs.map(r => clean(r.employee_id)).filter(Boolean))];
    const emps = ids.length
      ? await query<RowDataPacket[]>(`SELECT id, full_name, emp_code, email_id, profile_photo, designation, manager_id FROM employees WHERE id IN (${ids.map(() => '?').join(',')})`, ids)
      : [];
    const byId = new Map(emps.map(e => [clean(e.id), e]));
    const mgrIds = [...new Set(emps.map(e => clean(e.manager_id)).filter(Boolean))];
    const mgrs = mgrIds.length
      ? await query<RowDataPacket[]>(`SELECT id, full_name FROM employees WHERE id IN (${mgrIds.map(() => '?').join(',')})`, mgrIds)
      : [];
    const mgrName = new Map(mgrs.map(m => [clean(m.id), m.full_name]));
    const steps = await query<RowDataPacket[]>('SELECT workflow_id, step_order, approver_type FROM approval_workflow_steps');
    const stepType = new Map(steps.map(s => [`${clean(s.workflow_id)}:${Number(s.step_order)}`, s.approver_type]));

    const deptMap = await departmentsByDesignation();
    const stepsBy = await stepIndex(), roleNames = await roleNameMap();
    const rows = [];
    for (const r of reqs) {
      const e = byId.get(clean(r.employee_id));
      if (!e) continue; // the employee was deleted
      if (empQ && clean(e.emp_code) !== empQ) continue;
      if (status && clean(r.status).toLowerCase() !== status.trim().toLowerCase()) continue;
      if (type && clean(r.leave_type).toLowerCase() !== type.trim().toLowerCase()) continue;
      // a request matches the range when it overlaps it
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) && day(r.end_date) < dateFrom) continue;
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo) && day(r.start_date) > dateTo) continue;
      if (search && !`${e.full_name || ''} ${e.emp_code || ''}`.toLowerCase().includes(search)) continue;
      const stype = r.workflow_id ? stepType.get(`${clean(r.workflow_id)}:${Number(r.current_step)}`) || null : null;
      const withManager = clean(r.status).toLowerCase() === 'pending' && stype === 'MANAGER' && !!clean(e.manager_id);
      rows.push({ ...r, emp_name: e.full_name, emp_code: e.emp_code, profile_photo: e.profile_photo, designation: e.designation || '', emp_dept: deptOf(deptMap, e.designation), step_type: stype, manager_name: mgrName.get(clean(e.manager_id)) || null, with_manager: withManager, ...(() => { const v = stepView(r.workflow_id ? stepsBy.get(`${clean(r.workflow_id)}:${Number(r.current_step)}`) || null : null, user, { hasManager: !!clean(e.manager_id), requesterEmail: e.email_id, roleNames, permission: 'approve_leave' }); return { step_with: v.with, can_act: v.can_act, can_escalate: v.can_escalate }; })() });
    }
    // ?summary=1: one line for each employee (how many requests, in which state) - the Employee-wise view; ?emp_code= : the requests of one employee
    if (searchParams.get('summary')) {
      const g = new Map<string, any>();
      for (const r of rows) {
        const k = clean(r.emp_code);
        const x = g.get(k) || { emp_code: k, name: r.emp_name || k, designation: r.designation || '', emp_dept: r.emp_dept || '', pending: 0, with_manager: 0, approved: 0, rejected: 0, cancelled: 0, total: 0, latest: '' };
        const st = clean(r.status).toLowerCase();
        if (st === 'pending') { if (r.with_manager) x.with_manager++; else x.pending++; } else if (st === 'approved') x.approved++; else if (st === 'rejected') x.rejected++; else if (st === 'cancelled') x.cancelled++;
        x.total++;
        const d = day(r.start_date); if (d > x.latest) x.latest = d;
        g.set(k, x);
      }
      const list = [...g.values()].sort((a, b) => String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase()));
      return jsonSuccess({ summary: list, total: list.length });
    }
    return jsonSuccess({ requests: rows.slice(offset, offset + perPage), total: rows.length, page, per_page: perPage });
  } catch (e: any) {
    return jsonError(e, 500);
  }
}

export const GET = withApiLog(GET_handler);

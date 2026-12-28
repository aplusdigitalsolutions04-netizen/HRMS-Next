// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, uuidv4 } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';
import { RULE_MODULES, readRule, writeRuleWorkflow, parseList } from '@/lib/approval-rules';
import { getCorrectionTypes } from '@/lib/correction-types';
import { ensureLeaveTypes } from '@/lib/masters';

// Approval Rules: only the Admin (the company head) sets them.
const shape = (r: any) => ({ id: r.id, module_key: r.module_key, name: r.name, requester_group: r.requester_group, match_types: parseList(r.match_types), min_days: r.min_days == null ? null : Number(r.min_days), steps: (() => { try { return JSON.parse(r.steps); } catch { return []; } })(), is_active: Number(r.is_active) === 1 });

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.role !== 'ADMIN') return jsonError('Only the Admin can set approval rules', 403);
    await ensureLeaveTypes();
    const rules = await query<RowDataPacket[]>('SELECT * FROM approval_rules ORDER BY module_key, created_at');
    const roles = await query<RowDataPacket[]>('SELECT id, name FROM system_roles ORDER BY name');
    const lt = await query<RowDataPacket[]>('SELECT name FROM leave_types WHERE is_active = 1 ORDER BY name');
    const ct = (await getCorrectionTypes(false)).map((t: any) => t.name);
    const people = await query<RowDataPacket[]>("SELECT approval_group AS g, COUNT(*) AS n FROM employees WHERE is_deleted = 0 GROUP BY approval_group");
    return jsonSuccess({
      rules: rules.map(shape), roles, modules: RULE_MODULES,
      kinds: { leave: lt.map(r => r.name), regularization: ct, wfh: [] },
      people: Object.fromEntries(people.map(p => [p.g || 'EMPLOYEE', Number(p.n)])),
    });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.role !== 'ADMIN') return jsonError('Only the Admin can set approval rules', 403);
    const r: any = await readRule(await req.json());
    if (r.error) return jsonError(r.error, 422);
    const id = uuidv4();
    const key = await writeRuleWorkflow(id, r.module_key, r.name, r.steps);
    await execute('INSERT INTO approval_rules (id, module_key, name, requester_group, match_types, min_days, steps, workflow_key, is_active, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [id, r.module_key, r.name, r.group, JSON.stringify(r.types), r.md, JSON.stringify(r.steps), key, r.active, user.email]);
    await auditFrom(user, 'approval_rule_created', 'approval_rule', id, { module: r.module_key, name: r.name, steps: r.steps.map(s => s.type).join(' > ') });
    return jsonSuccess({ id, message: 'Rule saved' }, 201);
  } catch (e: any) { return jsonError(e, 500); }
}
export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

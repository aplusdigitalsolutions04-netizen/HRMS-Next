// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';
import { writeRuleWorkflow, readRule } from '@/lib/approval-rules';

async function PUT_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.role !== 'ADMIN') return jsonError('Only the Admin can set approval rules', 403);
    const { id } = await params;
    const ex = await query<RowDataPacket[]>('SELECT id FROM approval_rules WHERE id = ?', [id]);
    if (ex.length === 0) return jsonError('Rule not found', 404);
    const r: any = await readRule(await req.json());
    if (r.error) return jsonError(r.error, 422);
    // a new workflow: the requests that are already on their way keep the one they started with
    const key = await writeRuleWorkflow(id, r.module_key, r.name, r.steps);
    await execute('UPDATE approval_rules SET module_key=?, name=?, requester_group=?, match_types=?, min_days=?, steps=?, workflow_key=?, is_active=?, updated_at=NOW() WHERE id=?',
      [r.module_key, r.name, r.group, JSON.stringify(r.types), r.md, JSON.stringify(r.steps), key, r.active, id]);
    await auditFrom(user, 'approval_rule_updated', 'approval_rule', id, { module: r.module_key, name: r.name, steps: r.steps.map(s => s.type).join(' > ') });
    return jsonSuccess({ message: 'Rule saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

async function DELETE_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.role !== 'ADMIN') return jsonError('Only the Admin can set approval rules', 403);
    const { id } = await params;
    const ex = await query<RowDataPacket[]>('SELECT name, workflow_key FROM approval_rules WHERE id = ?', [id]);
    if (ex.length === 0) return jsonError('Rule not found', 404);
    if (ex[0].workflow_key) await execute('UPDATE approval_workflows SET is_active = 0 WHERE module_key = ?', [ex[0].workflow_key]);
    await execute('DELETE FROM approval_rules WHERE id = ?', [id]);
    await auditFrom(user, 'approval_rule_deleted', 'approval_rule', id, { name: ex[0].name });
    return jsonSuccess({ message: 'Rule deleted' });
  } catch (e: any) { return jsonError(e, 500); }
}
export const PUT = withApiLog(PUT_handler);
export const DELETE = withApiLog(DELETE_handler);

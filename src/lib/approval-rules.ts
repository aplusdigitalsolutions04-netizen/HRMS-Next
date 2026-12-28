// @ts-nocheck
// Approval Rules (Settings > Approval Rules): who has to approve a request, depending on who asks for it.
// A rule says: for <request type> raised by <a normal employee | someone in a role | anyone> [of these kinds] [of at least N days], the request goes
// through <these steps>. The first rule that fits is used; when none fits the old way (reporting manager, then HR) stays.
// Each rule keeps a workflow of its own (approval_workflows / _steps), so a request already on its way is never changed by editing a rule:
// saving a rule makes a new workflow and leaves the one the pending requests hold as it is.
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { uuidv4 } from './utils';
import { ensureManagerHrWorkflow } from './approvalEngine';

export const RULE_MODULES: Record<string, { name: string; kinds: string }> = {
  leave: { name: 'Leave', kinds: 'Leave type' },
  wfh: { name: 'Work From Home', kinds: '' },
  regularization: { name: 'Attendance correction', kinds: 'Correction type' },
};
export type RuleStep = { type: 'MANAGER' | 'HR' | 'ROLE' | 'ADMIN'; role_id?: string; escalate?: boolean };

const STEP_TYPES = ['MANAGER', 'HR', 'ROLE', 'ADMIN'];

export function cleanSteps(raw: any): { steps: RuleStep[]; error?: string } {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length === 0) return { steps: [], error: 'Add at least one step' };
  if (list.length > 5) return { steps: [], error: 'A rule can have at most 5 steps' };
  const steps: RuleStep[] = [];
  for (let i = 0; i < list.length; i++) {
    const t = String(list[i]?.type || '').toUpperCase();
    if (!STEP_TYPES.includes(t)) return { steps: [], error: `Step ${i + 1}: choose who approves` };
    if (t === 'MANAGER' && i !== 0) return { steps: [], error: 'The reporting manager can only be the first step' };
    const s: RuleStep = { type: t as any };
    if (t === 'ROLE') { s.role_id = String(list[i].role_id || ''); if (!s.role_id) return { steps: [], error: `Step ${i + 1}: choose the role` }; }
    if (list[i].escalate) {
      if (t === 'ADMIN') return { steps: [], error: 'The Admin is the last word; nothing is above the Admin' };
      if (i === list.length - 1) return { steps: [], error: `Step ${i + 1}: "may send up" needs a step after it` };
      s.escalate = true;
    }
    steps.push(s);
  }
  return { steps };
}

const STEP_LABEL: Record<string, string> = { MANAGER: 'Reporting Manager', HR: 'HR Approval', ADMIN: 'Admin Approval', ROLE: 'Role Approval' };

// Writes a new workflow for the rule (the pending requests keep the old one) and returns its key.
export async function writeRuleWorkflow(ruleId: string, moduleKey: string, name: string, steps: RuleStep[]): Promise<string> {
  const old = await query<RowDataPacket[]>('SELECT workflow_key FROM approval_rules WHERE id = ?', [ruleId]).catch(() => []);
  if (old[0]?.workflow_key) await execute('UPDATE approval_workflows SET is_active = 0 WHERE module_key = ?', [old[0].workflow_key]);
  // approval_workflows.module_key holds 50 characters: the module, a short mark of the rule and of this version
  const key = `${moduleKey}#${ruleId.replace(/-/g, '').slice(0, 8)}${Date.now().toString(36)}`;
  const wid = uuidv4();
  await execute('INSERT INTO approval_workflows (id, module_key, name, is_active) VALUES (?,?,?,1)', [wid, key, name]);
  let n = 1;
  for (const s of steps) {
    await execute('INSERT INTO approval_workflow_steps (id, workflow_id, step_order, approver_type, specific_user_id, label, escalate_to_next) VALUES (?,?,?,?,?,?,?)',
      [uuidv4(), wid, n++, s.type, s.type === 'ROLE' ? s.role_id : null, STEP_LABEL[s.type], s.escalate ? 1 : 0]);
  }
  return key;
}

// The workflow a new request goes through: the first rule that fits, else the usual manager -> HR one.
export async function workflowKeyFor(moduleKey: string, moduleName: string, employeeId: string, ctx: { type?: string; days?: number } = {}): Promise<string> {
  try {
    const emp = (await query<RowDataPacket[]>('SELECT approval_group FROM employees WHERE id = ?', [employeeId]))[0];
    const group = emp?.approval_group ? String(emp.approval_group) : 'EMPLOYEE';
    const rules = await query<RowDataPacket[]>("SELECT * FROM approval_rules WHERE module_key = ? AND is_active = 1 AND workflow_key IS NOT NULL", [moduleKey]);
    const fits = rules.filter((r) => {
      if (r.requester_group !== 'ANY' && r.requester_group !== group) return false;
      const kinds = parseList(r.match_types);
      if (kinds.length && !kinds.map((x) => x.toLowerCase()).includes(String(ctx.type || '').toLowerCase())) return false;
      if (r.min_days != null && Number(r.min_days) > 0 && !(Number(ctx.days || 0) >= Number(r.min_days))) return false;
      return true;
    });
    const score = (r: any) => (r.requester_group !== 'ANY' ? 4 : 0) + (parseList(r.match_types).length ? 2 : 0) + (Number(r.min_days) > 0 ? 1 : 0);
    fits.sort((a, b) => score(b) - score(a) || String(a.created_at).localeCompare(String(b.created_at)));
    if (fits[0]) {
      const wf = await query<RowDataPacket[]>('SELECT id FROM approval_workflows WHERE module_key = ? AND is_active = 1', [fits[0].workflow_key]);
      if (wf.length) return fits[0].workflow_key;
    }
  } catch (e: any) { console.error('[approval-rules] using the default flow:', e?.message || e); }
  await ensureManagerHrWorkflow(moduleKey, `${moduleName} Approval`);
  return moduleKey;
}

export function parseList(v: any): string[] {
  if (Array.isArray(v)) return v.map(String);
  try { const a = JSON.parse(String(v || '[]')); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
}

// A rule as typed on the page, checked. { error } when something is wrong.
export async function readRule(body: any) {
  const module_key = String(body.module_key || '');
  if (!RULE_MODULES[module_key]) return { error: 'Choose the request type' };
  const name = String(body.name || '').trim().slice(0, 120);
  if (!name) return { error: 'Give the rule a name' };
  const group = String(body.requester_group || 'EMPLOYEE');
  if (!['EMPLOYEE', 'ANY'].includes(group)) {
    const r = await query<RowDataPacket[]>('SELECT id FROM system_roles WHERE id = ?', [group]);
    if (r.length === 0) return { error: 'That role does not exist' };
  }
  const { steps, error } = cleanSteps(body.steps);
  if (error) return { error };
  for (const s of steps) if (s.type === 'ROLE') {
    const r = await query<RowDataPacket[]>('SELECT id FROM system_roles WHERE id = ?', [s.role_id]);
    if (r.length === 0) return { error: 'A role in the steps does not exist' };
  }
  const types = Array.isArray(body.match_types) ? body.match_types.map(String).filter(Boolean) : [];
  const md = body.min_days === '' || body.min_days == null ? null : Number(body.min_days);
  if (md != null && (isNaN(md) || md < 0 || md > 365)) return { error: 'Days must be a number' };
  return { module_key, name, group, steps, types, md: md || null, active: body.is_active === false ? 0 : 1 };
}


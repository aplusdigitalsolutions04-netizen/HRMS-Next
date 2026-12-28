// @ts-nocheck
// Generic, reusable multi-step approval engine.
// Any request type (leave, wfh, expense, ...) can drive its workflow through
// this module instead of hardcoding "who approves this" per module.
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { uuidv4, checkPermission } from './utils';
import type { AuthUser } from './auth';

// Step types:  MANAGER = the reporting manager;  HR = an account that has the permission of the module (approve_leave ...);
//              ROLE = an account that has the role in specific_user_id (a role from the Roles page);  ADMIN = the Admin (company head);
//              SPECIFIC_USER = one named person.
// escalate_to_next: the person at this step may decide the request, or send it up to the next step (usually the Admin) instead.
export interface WorkflowStep extends RowDataPacket {
  id: string;
  workflow_id: string;
  step_order: number;
  approver_type: 'MANAGER' | 'HR' | 'ROLE' | 'ADMIN' | 'SPECIFIC_USER';
  specific_user_id: string | null;
  label: string | null;
  escalate_to_next?: number | null;
}

// Is this the step where an approval finishes the request? The last step is; so is a step that may send the request up (approving it there decides it).
export function endsOnApprove(step: WorkflowStep | null, currentOrder: number, maxStep: number): boolean {
  return !step || currentOrder >= maxStep || !!Number(step.escalate_to_next);
}

// Creates the "Reporting Manager, then HR" workflow for a module the first time it is needed.
export async function ensureManagerHrWorkflow(moduleKey: string, name: string): Promise<void> {
  try {
    const ex = await query<RowDataPacket[]>('SELECT id FROM approval_workflows WHERE module_key=?', [moduleKey]);
    if (ex.length > 0) return;
    const id = uuidv4();
    await execute('INSERT INTO approval_workflows (id, module_key, name, is_active) VALUES (?,?,?,1)', [id, moduleKey, name]);
    await execute('INSERT INTO approval_workflow_steps (id, workflow_id, step_order, approver_type, label) VALUES (?,?,1,?,?)', [uuidv4(), id, 'MANAGER', 'Reporting Manager']);
    await execute('INSERT INTO approval_workflow_steps (id, workflow_id, step_order, approver_type, label) VALUES (?,?,2,?,?)', [uuidv4(), id, 'HR', 'HR Approval']);
  } catch (e: any) { console.error('[approval] could not create workflow', moduleKey, e?.message); }
}

export async function getWorkflowSteps(moduleKey: string): Promise<{ workflowId: string; steps: WorkflowStep[] } | null> {
  const wf = await query<RowDataPacket[]>('SELECT * FROM approval_workflows WHERE module_key=? AND is_active=1', [moduleKey]);
  if (wf.length === 0) return null;
  const steps = await query<WorkflowStep[]>('SELECT * FROM approval_workflow_steps WHERE workflow_id=? ORDER BY step_order ASC', [wf[0].id]);
  if (steps.length === 0) return null;
  return { workflowId: wf[0].id, steps };
}

/**
 * Resolve the first actionable step for a brand-new request, skipping steps
 * that can't apply (e.g. a MANAGER step when the employee has no manager).
 */
export async function initApproval(moduleKey: string, employeeId: string): Promise<{ workflowId: string | null; startStep: number }> {
  const wfData = await getWorkflowSteps(moduleKey);
  if (!wfData) return { workflowId: null, startStep: 1 };

  const emp = await query<RowDataPacket[]>('SELECT manager_id FROM employees WHERE id=?', [employeeId]);
  const managerId = emp[0]?.manager_id || null;

  let startStep = wfData.steps[0].step_order;
  for (const step of wfData.steps) {
    if (step.approver_type === 'MANAGER' && !managerId) {
      startStep = step.step_order + 1; // no manager assigned - skip straight to the next step
      continue;
    }
    startStep = step.step_order;
    break;
  }
  const maxStep = wfData.steps[wfData.steps.length - 1].step_order;
  if (startStep > maxStep) startStep = maxStep;
  return { workflowId: wfData.workflowId, startStep };
}

export async function getStep(workflowId: string, stepOrder: number): Promise<WorkflowStep | null> {
  const rows = await query<WorkflowStep[]>('SELECT * FROM approval_workflow_steps WHERE workflow_id=? AND step_order=?', [workflowId, stepOrder]);
  return rows[0] || null;
}

export async function getMaxStep(workflowId: string): Promise<number> {
  const rows = await query<RowDataPacket[]>('SELECT MAX(step_order) as m FROM approval_workflow_steps WHERE workflow_id=?', [workflowId]);
  return rows[0]?.m || 1;
}

/**
 * Can this authenticated user act (approve/reject) on the given step for the
 * given employee's request?
 */
export async function canActOnStep(step: WorkflowStep | null, user: AuthUser, employeeId: string, hrPermissionKey: string = 'approve_leave'): Promise<boolean> {
  if (!step) return false;
  // nobody decides their own request
  const me = await query<RowDataPacket[]>('SELECT email_id, manager_id FROM employees WHERE id=?', [employeeId]);
  if (user.email && me[0]?.email_id && String(me[0].email_id).toLowerCase() === String(user.email).toLowerCase()) return false;
  if (step.approver_type === 'MANAGER') {
    // an employee with no reporting manager: the request waits for HR instead of for nobody
    if (!me[0]?.manager_id) return user.type === 'admin' && checkPermission(user, hrPermissionKey);
    if (user.type !== 'employee') return false;
    return me[0].manager_id === user.id;
  }
  return adminMayActOnStep(step, user, hrPermissionKey);
}

// the steps done by an administrator account
export function adminMayActOnStep(step: WorkflowStep, user: AuthUser, hrPermissionKey: string): boolean {
  if (user.type !== 'admin') return step.approver_type === 'SPECIFIC_USER' && user.id === step.specific_user_id;
  if (step.approver_type === 'HR') return checkPermission(user, hrPermissionKey);
  if (step.approver_type === 'ADMIN') return user.role === 'ADMIN';
  if (step.approver_type === 'ROLE') return user.role === 'ADMIN' || (user.role_id === step.specific_user_id && checkPermission(user, hrPermissionKey));
  if (step.approver_type === 'SPECIFIC_USER') return user.id === step.specific_user_id;
  return false;
}

// What the lists of requests show for one request waiting at a step: who it is with, whether the person looking may decide it, and whether they may send it up.
export interface StepView { with: string; can_act: boolean; can_escalate: boolean }
export function stepView(step: WorkflowStep | null, user: AuthUser, o: { hasManager: boolean; requesterEmail?: string | null; roleNames: Map<string, string>; permission: string }): StepView {
  if (!step) return { with: '', can_act: checkPermission(user, o.permission), can_escalate: false };
  const own = !!user.email && !!o.requesterEmail && String(o.requesterEmail).toLowerCase() === String(user.email).toLowerCase();
  const t = step.approver_type;
  const label = t === 'MANAGER' ? (o.hasManager ? 'Manager' : 'HR') : t === 'ADMIN' ? 'Admin' : t === 'ROLE' ? (o.roleNames.get(String(step.specific_user_id)) || 'Role') : t === 'HR' ? 'HR' : 'Approver';
  const can = !own && (t === 'MANAGER' ? (!o.hasManager && user.type === 'admin' && checkPermission(user, o.permission)) : adminMayActOnStep(step, user, o.permission));
  return { with: label, can_act: can, can_escalate: can && !!Number(step.escalate_to_next) };
}

export async function roleNameMap(): Promise<Map<string, string>> {
  const r = await query<RowDataPacket[]>('SELECT id, name FROM system_roles').catch(() => []);
  return new Map(r.map((x: any) => [String(x.id), String(x.name)]));
}

// Every step of every workflow, for the lists: key "workflowId:order"
export async function stepIndex(): Promise<Map<string, WorkflowStep>> {
  const steps = await query<WorkflowStep[]>('SELECT * FROM approval_workflow_steps');
  return new Map(steps.map(s => [`${String(s.workflow_id).trim()}:${Number(s.step_order)}`, s]));
}

export async function recordAction(
  requestType: string,
  requestId: string | number,
  stepOrder: number,
  user: AuthUser,
  action: 'APPROVED' | 'REJECTED',
  remarks?: string
): Promise<void> {
  await execute(
    'INSERT INTO approval_actions (id, request_type, request_id, step_order, actor_type, actor_id, actor_name, action, remarks, acted_at) VALUES (?,?,?,?,?,?,?,?,?,NOW())',
    [uuidv4(), requestType, String(requestId), stepOrder, user.type, user.id, user.name || user.email, action, remarks || null]
  );
}

export async function getActionHistory(requestType: string, requestId: string | number) {
  return query<RowDataPacket[]>(
    'SELECT * FROM approval_actions WHERE request_type=? AND request_id=? ORDER BY acted_at ASC',
    [requestType, String(requestId)]
  );
}

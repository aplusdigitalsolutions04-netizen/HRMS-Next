// @ts-nocheck
import { AsyncLocalStorage } from 'async_hooks';

// One place that keeps every company's data apart.
//
// A request runs inside a scope (withApiLog opens it); once the signed-in person is known, authUserFromToken puts the company of
// the sign-in token into it. From then on every query made through query() / execute() is rewritten here:
//   - reading a company table (employees, holidays, leave types ...) reads that company's rows only;
//   - reading what belongs to an employee (attendance, leave, payslips ...) reads the rows of that company's employees only;
//   - changing or deleting such a row by id works only on that company's rows;
//   - a new row in a company table is saved with the company.
// Outside a request (a background job) nothing is narrowed, and a new row goes to the first company.
// A query that has to see every company starts with the comment  /*all-companies*/

interface Store { companyId?: string }
const g = globalThis as any;
export const companyStore: AsyncLocalStorage<Store> = g.__hrmCoStore || (g.__hrmCoStore = new AsyncLocalStorage());
export const runInCompanyScope = <T>(fn: () => T): T => companyStore.run({}, fn);
export function setScopeCompany(id?: string) { const s = companyStore.getStore(); if (s && id) s.companyId = id; }
export const scopeCompany = (): string => companyStore.getStore()?.companyId || '';
export function setDefaultCompany(id: string) { g.__hrmDefaultCompany = id; }

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// tables with their own company_id column
export const DIRECT_TABLES = ['employees', 'holidays', 'leave_types', 'departments', 'designations', 'company_settings', 'letterhead_settings', 'announcements',
  'attendance_templates', 'correction_types', 'letter_templates', 'email_templates', 'approval_rules', 'interview_candidates', 'assets', 'asset_types',
  'smtp_settings', 'etimeoffice_settings', 'statutory_rules', 'request_types', 'el_frequencies', 'status_master', 'template_categories',
  'email_drafts', 'email_logs', 'email_reminders', 'audit_logs', 'salary_sheet_approvals'];

// system_settings holds both kinds: the settings of the application itself (limits, password rules, backups ... company_id empty, shared
// by every company) and the business settings (attendance rules, payroll, leave year, mail, TeamOffice ... one set per company).
export const SETTINGS_TABLE = 'system_settings';
export const isGlobalSetting = (key: string) =>
  /^(api_log_|backup_|last_backup|cfg_|leave_alloc_migrated|letter_words_|letter_templates_v)/.test(key) || /_seeded$/.test(key);
export const GLOBAL_SETTING_SQL = "setting_key REGEXP '^(api_log_|backup_|last_backup|cfg_|leave_alloc_migrated|letter_words_|letter_templates_v)' OR setting_key REGEXP '_seeded$'";
// tables of an employee's own records: [column holding the employee, 'emp_code' | 'id' of the employees table]
const E_CODE: [string, string] = ['emp_code', 'emp_code'];
export const VIA_EMPLOYEE: Record<string, [string, string]> = {
  attendance: E_CODE, attendance_changes: E_CODE, attendance_regularizations: E_CODE, correction_unlocks: E_CODE, el_ledger: E_CODE,
  leave_allocation_log: E_CODE, leave_opening_balances: E_CODE, payslips: E_CODE, salary_adjustments: E_CODE, salary_revisions: E_CODE,
  employee_cl_quota: E_CODE, salary_structures: E_CODE, letters_issued: E_CODE, employee_credentials: E_CODE, attendance_summary: ['employee_code', 'emp_code'],
  leave_requests: ['employee_id', 'id'], wfh_requests: ['employee_id', 'id'], asset_assignments: ['employee_id', 'id'], document_approvals: ['employee_id', 'id'],
  document_expiry: ['employee_id', 'id'], document_reupload_permissions: ['employee_id', 'id'], employee_exits: ['employee_id', 'id'],
  help_tickets: ['employee_id', 'id'], leave_balances: ['employee_id', 'id'],
};

const NAMES = [...DIRECT_TABLES, ...Object.keys(VIA_EMPLOYEE), SETTINGS_TABLE].sort((a, b) => b.length - a.length);
const RESERVED = /^(WHERE|LEFT|RIGHT|INNER|OUTER|CROSS|NATURAL|JOIN|ON|USING|GROUP|ORDER|LIMIT|HAVING|UNION|FOR|LOCK|SET|SELECT|VALUES|STRAIGHT_JOIN|PARTITION|FORCE|USE|IGNORE|WINDOW|FROM)$/i;
const TABLE_RE = new RegExp('\\b(FROM|JOIN)(\\s+)`?(' + NAMES.join('|') + ')`?(?![\\w.`])(\\s+(?:AS\\s+)?(\\w+))?', 'gi');

// the rows of a table that belong to the company, as something that can stand in a FROM / JOIN
function derived(table: string, c: string): string {
  const t = table.toLowerCase();
  if (t === SETTINGS_TABLE) return `(SELECT * FROM ${t} WHERE company_id IN ('${c}', ''))`;
  if (DIRECT_TABLES.includes(t)) return `(SELECT * FROM ${t} WHERE company_id = '${c}')`;
  const [col, key] = VIA_EMPLOYEE[t];
  return `(SELECT * FROM ${t} WHERE ${col} IN (SELECT ${key} FROM employees WHERE company_id = '${c}'))`;
}
// the same as a condition on the rows of a table (for UPDATE and DELETE)
function guard(table: string, c: string, q = ''): string {
  const t = table.toLowerCase(), p = q ? q + '.' : '';
  if (t === SETTINGS_TABLE) return `${p}company_id IN ('${c}', '')`;
  if (DIRECT_TABLES.includes(t)) return `${p}company_id = '${c}'`;
  const [col, key] = VIA_EMPLOYEE[t];
  return `${p}${col} IN (SELECT ${key} FROM employees WHERE company_id = '${c}')`;
}

// the index of the first depth-0 occurrence of a word (outside quotes and brackets) at or after from, or -1
function topLevel(sql: string, re: RegExp, from = 0): number {
  let depth = 0, q = '';
  for (let i = from; i < sql.length; i++) {
    const ch = sql[i];
    if (q) { if (ch === '\\') i++; else if (ch === q) q = ''; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { q = ch; continue; }
    if (ch === '(') depth++; else if (ch === ')') depth--;
    else if (depth === 0 && /\s/.test(ch)) { re.lastIndex = 0; const m = re.exec(sql.slice(i + 1, i + 12)); if (m && m.index === 0) return i + 1; }
  }
  return -1;
}

// INSERT INTO t (a, b) VALUES (...), (...)  ->  adds company_id to the column list and to every row
function addCompanyToInsert(sql: string, c: string, params: any[] = []): string | null {
  // INSERT INTO t (a, b) SELECT x, y FROM ...  ->  the company is added to the end of the selected columns
  const ms = /^(\s*INSERT\s+(?:IGNORE\s+)?INTO\s+`?\w+`?\s*)\(([^)]*)\)(\s*SELECT\s)/i.exec(sql);
  if (ms && !/company_id/i.test(ms[2])) {
    const f = topLevel(sql, /^FROM\b/i, ms[0].length);
    if (f < 0) return null;
    return ms[1] + '(' + ms[2] + ', company_id)' + ms[3] + sql.slice(ms[0].length, f).trimEnd() + `, '${c}' ` + sql.slice(f);
  }
  const m = /^(\s*INSERT\s+(?:IGNORE\s+)?INTO\s+`?\w+`?\s*)\(([^)]*)\)(\s*VALUES\s*)/i.exec(sql);
  if (!m || /company_id/i.test(m[2])) return null;
  const settings = new RegExp('^\\s*INSERT\\s+(?:IGNORE\\s+)?INTO\\s+`?' + SETTINGS_TABLE + '`?\\s*\\(', 'i').test(sql);
  const keyIdx = m[2].split(',').map(x => x.trim().replace(/`/g, '').toLowerCase()).indexOf('setting_key');
  if (settings && keyIdx < 0) return null;
  let qBefore = 0;
  let i = m[0].length, out = m[1] + '(' + m[2] + ', company_id)' + m[3];
  for (;;) {
    while (/\s/.test(sql[i] || '')) i++;
    if (sql[i] !== '(') return null;
    let depth = 0, q = '', j = i;
    for (; j < sql.length; j++) {
      const ch = sql[j];
      if (q) { if (ch === '\\') j++; else if (ch === q) q = ''; continue; }
      if (ch === "'" || ch === '"') { q = ch; continue; }
      if (ch === '(') depth++; else if (ch === ')') { depth--; if (depth === 0) break; }
    }
    if (j >= sql.length) return null;
    let cid = c;
    if (settings) {
      // a shared setting is saved with an empty company, a business setting with the company
      const parts: string[] = []; let d2 = 0, q2 = '', last = i + 1;
      for (let k = i + 1; k < j; k++) {
        const ch = sql[k];
        if (q2) { if (ch === '\\') k++; else if (ch === q2) q2 = ''; continue; }
        if (ch === "'" || ch === '"') { q2 = ch; continue; }
        if (ch === '(') d2++; else if (ch === ')') d2--; else if (ch === ',' && d2 === 0) { parts.push(sql.slice(last, k)); last = k + 1; }
      }
      parts.push(sql.slice(last, j));
      const el = (parts[keyIdx] || '').trim();
      let key = '';
      if (el.startsWith("'")) key = el.slice(1, -1);
      else if (el === '?') { let n = qBefore; for (let x = 0; x < keyIdx; x++) n += (parts[x].match(/\?/g) || []).length; key = String(params[n] ?? ''); }
      cid = key && isGlobalSetting(key) ? '' : c;
    }
    qBefore += (sql.slice(i, j).match(/\?/g) || []).length;
    out += sql.slice(i, j) + `, '${cid}')`;
    i = j + 1;
    let k = i; while (/\s/.test(sql[k] || '')) k++;
    if (sql[k] === ',') { out += ','; i = k + 1; continue; }
    return out + sql.slice(i);
  }
}

export function scopeSql(sql: string, params: any[] = []): { sql: string; insertInto?: string } {
  if (typeof sql !== 'string' || sql.includes('/*all-companies*/')) return { sql };
  const store = scopeCompany();
  const dflt = g.__hrmDefaultCompany || '';
  const kind = /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/i.exec(sql)?.[1]?.toUpperCase() || '';
  // a new row of a company table is saved with the company
  if (kind === 'INSERT') {
    const into = /^\s*INSERT\s+(?:IGNORE\s+)?INTO\s+`?(\w+)`?/i.exec(sql)?.[1]?.toLowerCase();
    const c = store || dflt;
    if (into && (DIRECT_TABLES.includes(into) || into === SETTINGS_TABLE) && GUID.test(c)) {
      const withCol = addCompanyToInsert(sql, c, params);
      if (withCol) return { sql: withCol };
      return { sql, insertInto: into };
    }
  }
  // outside a request (a background job) only the shared settings and the first company's own are seen
  const reading = store && GUID.test(store) ? store : (GUID.test(dflt) && /\bsystem_settings\b/i.test(sql) && kind !== 'INSERT' ? dflt : '');
  if (!reading) return { sql };
  const storeId = reading;
  let s = sql;
  // UPDATE / DELETE of a company table by id: only the company's own rows
  if (kind === 'UPDATE' || kind === 'DELETE') {
    const m = /^(\s*(?:UPDATE|DELETE\s+FROM)\s+)`?(\w+)`?(?:\s+(?:AS\s+)?(?!SET\b|WHERE\b)(\w+))?/i.exec(s);
    const t = m?.[2]?.toLowerCase();
    if (m && t && (DIRECT_TABLES.includes(t) || VIA_EMPLOYEE[t] || t === SETTINGS_TABLE) && !/\bJOIN\b/i.test(s.slice(0, topLevel(s, /^WHERE\b/i) >= 0 ? topLevel(s, /^WHERE\b/i) : s.length))) {
      const w = topLevel(s, /^WHERE\b/i);
      if (w >= 0) {
        const after = w + 5;
        const endRel = [topLevel(s, /^ORDER\s+BY\b/i, after), topLevel(s, /^LIMIT\b/i, after)].filter(x => x >= 0);
        const end = endRel.length ? Math.min(...endRel) : s.length;
        s = s.slice(0, after) + ` ${guard(t, storeId, m[3] || '')} AND (` + s.slice(after, end) + ') ' + s.slice(end);
      }
    }
    if (kind === 'DELETE') return { sql: s };
  }
  s = s.replace(TABLE_RE, (all, kw, sp, table, tail, alias) => {
    if (alias && RESERVED.test(alias)) return `${kw}${sp}${derived(table, storeId)} ${table}${tail}`;
    return `${kw}${sp}${derived(table, storeId)} ${alias || table}`;
  });
  return { sql: s };
}

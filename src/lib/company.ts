// @ts-nocheck
import { query } from './db';
import { RowDataPacket } from 'mysql2';

// Which company a request is about. The company is in the sign-in token (cid), the same way as the IMS:
//  - sign-in picks the person's default company (user_companies.is_default, else the first one they may use);
//  - POST /api/auth/switch-company checks the person may use another company and gives a new token for it;
//  - an employee always works in the company the employee belongs to;
//  - the Admin, and a login with all_companies_access, may use every active company; any other login only those in user_companies.
// All ids are GUIDs. With only one company, this is always that company, so a single-company install behaves as before.

export interface Company { id: string; name: string; code: string | null; is_active: number; }

export async function allCompanies(onlyActive = false): Promise<Company[]> {
  return query<RowDataPacket[]>(`SELECT id, name, code, is_active FROM companies ${onlyActive ? 'WHERE is_active = 1' : ''} ORDER BY sort_order, name`) as any;
}

export async function firstCompanyId(): Promise<string> {
  const r = await query<RowDataPacket[]>('SELECT id FROM companies ORDER BY is_active DESC, sort_order, created_at LIMIT 1');
  return String(r[0]?.id || '');
}

// the companies an admin login may use (active ones), the default one first
export async function adminCompanies(adminId: string, role: string, allAccess: any): Promise<Company[]> {
  if (String(role).toUpperCase() === 'ADMIN' || Number(allAccess) === 1 || allAccess === true) return allCompanies(true);
  return query<RowDataPacket[]>(
    `SELECT c.id, c.name, c.code, c.is_active FROM user_companies uc JOIN companies c ON c.id = uc.company_id
      WHERE uc.user_id = ? AND c.is_active = 1 ORDER BY uc.is_default DESC, c.sort_order, c.name`, [adminId]) as any;
}

// the company a token works in: the one it asks for when the person may still use it, else the default one
export function pickCompany(list: Company[], asked?: string): string {
  return (list.find(c => c.id === asked) || list[0])?.id || '';
}

// the companies this person may work in (for the header switcher)
export async function companiesFor(user: any): Promise<Company[]> {
  if (!user) return [];
  if (user.type === 'employee') return (await allCompanies(true)).filter(c => c.id === user.companyId);
  return adminCompanies(user.id, user.role, user.all_companies);
}

// the company this request works in (never empty while at least one company exists)
export async function currentCompanyId(_req: Request, user: any): Promise<string> {
  return user?.companyId || firstCompanyId();
}

// true when the person works across companies (the Admin, or a login with all_companies_access)
export const hasAllCompaniesAccess = (user: any) => !!user && (user.role === 'ADMIN' || !!user.all_companies);

// true when more than one company exists: the screens then show the company switcher and the company columns
export async function isMultiCompany(): Promise<boolean> {
  const r = await query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM companies WHERE is_active = 1');
  return Number(r[0]?.n) > 1;
}

// Saves which companies a login may use. allAccess = works in every company (the Admin always does, whatever is saved here).
// Returns an error sentence, or '' when saved. At least one company is needed unless the login has all-companies access.
export async function saveUserCompanies(userId: string, body: any, fallbackCompanyId: string): Promise<string> {
  const { execute } = await import('./db');
  const allAccess = body.all_companies_access === true || body.all_companies_access === 1 || body.all_companies_access === '1' || body.all_companies_access === 'true';
  let ids: string[] = Array.isArray(body.company_ids) ? [...new Set(body.company_ids.map(String))] as string[] : [];
  const active = (await allCompanies(true)).map(c => c.id);
  if (ids.some(i => !active.includes(i))) return 'Please choose active companies only';
  if (!allAccess && ids.length === 0) ids = fallbackCompanyId ? [fallbackCompanyId] : [];
  if (!allAccess && ids.length === 0) return 'Choose at least one company for this login';
  const def = ids.includes(String(body.default_company_id || '')) ? String(body.default_company_id) : ids[0];
  await execute('UPDATE hr_admins SET all_companies_access = ? WHERE id = ?', [allAccess ? 1 : 0, userId]);
  await execute('DELETE FROM user_companies WHERE user_id = ?', [userId]);
  for (const c of ids) await execute('INSERT INTO user_companies (user_id, company_id, is_default) VALUES (?,?,?)', [userId, c, c === def ? 1 : 0]);
  return '';
}

// A new company starts with the same leave types, correction types and letter / email templates as the first company, so it can be used
// at once (each company then changes its own). People, holidays, departments and everything else start empty.
export async function copyMasters(toId: string): Promise<void> {
  const { query, execute } = await import('./db');
  const { randomUUID } = await import('crypto');
  const from = await firstCompanyId();
  if (!from || from === toId) return;
  for (const t of ['leave_types', 'correction_types', 'letter_templates', 'email_templates', 'request_types', 'el_frequencies', 'status_master', 'template_categories', 'statutory_rules']) {
    const rows = await query<RowDataPacket[]>(`/*all-companies*/ SELECT * FROM ${t} WHERE company_id = ?`, [from]).catch(() => []);
    for (const r of rows) {
      const row: any = { ...r, company_id: toId };
      if (typeof row.id === 'string') row.id = randomUUID(); else delete row.id;
      if ('guid' in row) row.guid = randomUUID();
      const cols = Object.keys(row);
      await execute(`/*all-companies*/ INSERT IGNORE INTO ${t} (${cols.map(c => '`' + c + '`').join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(c => row[c])).catch(() => {});
    }
  }
}

// the business settings (attendance rules, payroll, leave year ...) of the first company, as the start of a new company's own
export async function copySettings(toId: string): Promise<void> {
  const { execute } = await import('./db');
  const from = await firstCompanyId();
  if (!from || from === toId) return;
  await execute(
    `/*all-companies*/ INSERT IGNORE INTO system_settings (company_id, setting_key, setting_value, updated_on) SELECT ?, setting_key, setting_value, NOW() FROM system_settings WHERE company_id = ?
       AND setting_key NOT LIKE 'teamoffice\\_%' AND setting_key NOT LIKE 'requests\\_mail\\_%' AND setting_key NOT LIKE 'attendance\\_last\\_%' AND setting_key NOT LIKE 'payslip\\_auto\\_draft\\_done%' AND setting_key NOT LIKE '%signature%' AND setting_key NOT LIKE 'last\\_%'`, [toId, from]);
}

// Runs a background job once for every active company, each inside its own company scope (so the job reads and writes that company's data and settings).
export async function forEachCompany(fn: (companyId: string) => Promise<void>): Promise<void> {
  const { runInCompanyScope, setScopeCompany } = await import('./company-scope');
  for (const c of await allCompanies(true)) {
    await runInCompanyScope(async () => { setScopeCompany(c.id); await fn(c.id); }).catch((e: any) => console.error(`[company ${c.name}] job failed:`, e?.message || e));
  }
}

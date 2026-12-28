// @ts-nocheck
import { query } from './db';
import { RowDataPacket } from 'mysql2';

// What an employee sees as the person who decided a request: anybody who signs in to run the system (the Admin, HR ...) is just "HR".
// The Admin's name or e-mail address never goes to an employee. A reporting manager is an employee, so that name stays.
export async function reviewerMask(): Promise<(who: any) => string> {
  const rows = await query<RowDataPacket[]>('SELECT LOWER(email) AS e FROM hr_admins');
  const set = new Set(rows.map(r => r.e));
  return (who: any) => { const s = String(who ?? ''); return s && set.has(s.toLowerCase()) ? 'HR' : s; };
}

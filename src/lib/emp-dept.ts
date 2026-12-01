// @ts-nocheck
import { query } from './db';
import { RowDataPacket } from 'mysql2';

// An employee has a designation, and the designation belongs to a department (Masters > Designations). So the department of an employee is the
// department of their designation. A designation name that exists in two departments gives both ("IT, Software Eng."), never two rows.

// SQL: the department name(s) of the employee in the row of `alias` (use it as a column: `SELECT ${deptSql('e')} AS department`)
export const deptSqlFor = (designationExpr: string) =>
  `(SELECT GROUP_CONCAT(DISTINCT dp2.name ORDER BY dp2.name SEPARATOR ', ') FROM designations de2 JOIN departments dp2 ON de2.department_id = dp2.id WHERE de2.name = ${designationExpr} AND COALESCE(de2.is_deleted, 0) = 0)`;
export const deptSql = (alias = 'e') => deptSqlFor(`${alias}.designation`);

// JS (for the routes that put their tables together by hand): designation name (lower case) -> department name(s)
export async function departmentsByDesignation(): Promise<Map<string, string>> {
  const rows = await query<RowDataPacket[]>('SELECT de.name AS designation, dp.name AS department FROM designations de JOIN departments dp ON de.department_id = dp.id WHERE COALESCE(de.is_deleted, 0) = 0 ORDER BY dp.name');
  const m = new Map<string, string[]>();
  for (const r of rows) {
    const k = String(r.designation || '').trim().toLowerCase();
    if (!k) continue;
    const list = m.get(k) || [];
    if (!list.includes(r.department)) list.push(r.department);
    m.set(k, list);
  }
  return new Map([...m].map(([k, v]) => [k, v.join(', ')]));
}
export const deptOf = (map: Map<string, string>, designation: any) => map.get(String(designation || '').trim().toLowerCase()) || '';

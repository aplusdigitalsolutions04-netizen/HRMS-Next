import { query } from './db';
import { RowDataPacket } from 'mysql2';

// TeamOffice returns every company's punches in one list, and the sync runs once per company. A company's run must
// leave the other companies' people alone, and must look for an existing row across all companies - a row it cannot
// see looks missing, and the same day was then inserted again on every run.
export async function foreignEmpCodes(): Promise<Set<string>> {
  const all = await query<RowDataPacket[]>('/*all-companies*/ SELECT emp_code FROM employees');
  const own = new Set((await query<RowDataPacket[]>('SELECT emp_code FROM employees')).map(r => String(r.emp_code)));
  return new Set(all.map(r => String(r.emp_code)).filter(c => !own.has(c)));
}

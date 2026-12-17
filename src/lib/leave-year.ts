// @ts-nocheck
// The leave year (financial year) and the opening balances of the people who were already using leave when the portal was started.
// Both are set by HR in Masters > Leave Year & Opening Balance:
//   leave_year_start_month   the month the year of leave starts in (1 = January ... 4 = April). Casual Leave's yearly limit and its carry-forward
//                            run from this month, not always from January.
//   leave_opening_balances   per employee and year: Casual Leave already taken before the portal, and the Earned Leave balance carried in.
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';

const pad = (n: number) => String(n).padStart(2, '0');

export async function getLeaveYearStart(): Promise<number> {
  const r = await query<RowDataPacket[]>("SELECT setting_value FROM system_settings WHERE setting_key = 'leave_year_start_month'");
  const n = Math.floor(Number(r[0]?.setting_value));
  return n >= 1 && n <= 12 ? n : 1;
}

// the year (named by the calendar year it starts in) that a month belongs to
export const fyOf = (y: number, m: number, start: number) => (m >= start ? y : y - 1);
// 1..12: how far into its year a month is
export const idxOf = (m: number, start: number) => ((m - start + 12) % 12) + 1;
// the 12 [year, month] pairs of a year
export function fyMonths(fy: number, start: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < 12; i++) { const mm = start + i; out.push([fy + (mm > 12 ? 1 : 0), ((mm - 1) % 12) + 1]); }
  return out;
}
export const fyStartDate = (fy: number, start: number) => `${fy}-${pad(start)}-01`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fyLabel(fy: number, start: number) {
  const a = fyMonths(fy, start)[0], b = fyMonths(fy, start)[11];
  return `${MON[a[1] - 1]} ${a[0]} - ${MON[b[1] - 1]} ${b[0]}`;
}

// the first month of the year (1..12) that earns leave: the joining month or the "Count leave from" month, whichever is later
export function startIndexOf(rules: { countFrom: string }, joinedAt: Date | null, fy: number, start: number): number {
  const months = fyMonths(fy, start);
  const at = (y: number, m: number) => months.findIndex(p => p[0] === y && p[1] === m) + 1; // 0 = not in this year
  let s = 1;
  if (joinedAt) { const i = at(joinedAt.getFullYear(), joinedAt.getMonth() + 1); if (i > 0) s = Math.max(s, i); }
  const cf = /^(\d{4})-(\d{2})-\d{2}$/.exec(rules.countFrom || '');
  if (cf) { const i = at(Number(cf[1]), Number(cf[2])); if (i > 0) s = Math.max(s, i); }
  return s;
}

export async function ensureOpeningTable() {
  await execute(`CREATE TABLE IF NOT EXISTS leave_opening_balances (
    emp_code VARCHAR(50) NOT NULL, fy INT NOT NULL, cl_used DECIMAL(6,2) NOT NULL DEFAULT 0, el_balance DECIMAL(6,2) NOT NULL DEFAULT 0,
    note VARCHAR(255) NULL, updated_by VARCHAR(255) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (emp_code, fy)
  )`);
}

// opening numbers of a year by employee code (every employee when empCode is not given)
export async function getOpening(fy: number, empCode?: string): Promise<Map<string, { cl_used: number; el_balance: number }>> {
  await ensureOpeningTable();
  const rows = await query<RowDataPacket[]>(`SELECT emp_code, cl_used, el_balance FROM leave_opening_balances WHERE fy = ?${empCode ? ' AND emp_code = ?' : ''}`, empCode ? [fy, empCode] : [fy]);
  return new Map(rows.map(r => [String(r.emp_code), { cl_used: Number(r.cl_used) || 0, el_balance: Number(r.el_balance) || 0 }]));
}
// Earned Leave carried in, counted for every year up to this one (an opening entered for an earlier year still stands)
export async function getOpeningElUpTo(fy: number): Promise<Map<string, number>> {
  await ensureOpeningTable();
  const rows = await query<RowDataPacket[]>('SELECT emp_code, SUM(el_balance) AS e FROM leave_opening_balances WHERE fy <= ? GROUP BY emp_code', [fy]);
  return new Map(rows.map(r => [String(r.emp_code), Number(r.e) || 0]));
}

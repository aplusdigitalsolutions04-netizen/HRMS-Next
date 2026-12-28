// @ts-nocheck
// Where an attendance day came from, and what it looked like before it was changed by hand.
//   source: '' = the attendance system (punch / upload / sync), 'manual' = HR typed or edited it,
//           'correction' = an employee correction request that was approved, 'leave' / 'wfh' = made by an approved leave / WFH request.
//   attendance_changes keeps one line per change: the day before and after, who changed it and why.
import { query, execute } from './db';
import { uuidv4 } from './utils';
import { RowDataPacket } from 'mysql2';

export type AttSource = '' | 'manual' | 'correction' | 'leave' | 'wfh';

export function attendanceSource(remark: any): AttSource {
  const r = String(remark || '');
  if (!r.startsWith('Manual entry')) return '';
  if (r.startsWith('Manual entry: Leave approved')) return 'leave';
  if (r.startsWith('Manual entry: WFH approved')) return 'wfh';
  if (r.startsWith('Manual entry - attendance correction approved')) return 'correction';
  return 'manual';
}

// The remark to show people. The days the system wrote itself (an approved leave, WFH or correction) are not "manual entries", so the word is dropped.
export function cleanRemark(remark: any): string {
  const r = String(remark || '');
  const t = r.startsWith('Manual entry') && attendanceSource(r) !== 'manual' ? r.replace(/^Manual entry[:\s-]*/, '').replace(/^./, c => c.toUpperCase()) : r;
  // entries saved before with the older words read the same as new ones
  return t.replace(/^Manual entry(?! by HR)(: updated by HR)?(?=$|:)/, 'Manual entry by HR').replace(/approved by \S+@\S+/i, 'approved by HR');   // an approver's e-mail address is never shown
}

let ready = false;
export async function ensureChangesTable() {
  if (ready) return;
  await execute(`CREATE TABLE IF NOT EXISTS attendance_changes (
    id VARCHAR(36) PRIMARY KEY, emp_code VARCHAR(50) NOT NULL, att_date DATE NOT NULL, source VARCHAR(12) NOT NULL DEFAULT 'manual',
    old_in VARCHAR(8) NULL, old_out VARCHAR(8) NULL, old_status VARCHAR(20) NULL,
    new_in VARCHAR(8) NULL, new_out VARCHAR(8) NULL, new_status VARCHAR(20) NULL,
    changed_by VARCHAR(255) NULL, reason VARCHAR(255) NULL, changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX (emp_code, att_date), INDEX (att_date)
  )`);
  ready = true;
}

const hm = (t: any) => { const s = String(t ?? '').trim(); return !s || s === '--:--' ? null : s.slice(0, 5); };
type Snap = any;

// Records one change. Nothing is written when the day did not really change. Never throws: a failed history line must not undo the change itself.
export async function logAttendanceChange(empCode: string, date: string, before: Snap, after: Snap, by: string | null, source: AttSource | string, reason?: string | null) {
  try {
    const b = before ? { i: hm(before.in_time), o: hm(before.out_time), s: before.status || null } : { i: null, o: null, s: null };
    const a = after ? { i: hm(after.in_time), o: hm(after.out_time), s: after.status || null } : { i: null, o: null, s: null };
    if (b.i === a.i && b.o === a.o && b.s === a.s) return;
    await ensureChangesTable();
    await execute(
      'INSERT INTO attendance_changes (id, emp_code, att_date, source, old_in, old_out, old_status, new_in, new_out, new_status, changed_by, reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [uuidv4(), empCode, String(date).slice(0, 10), source || 'manual', b.i, b.o, b.s, a.i, a.o, a.s, by || null, reason ? String(reason).slice(0, 255) : null]
    );
  } catch (e: any) { console.error('[attendance-changes] could not record', e?.message); }
}

// Every change in a month (one employee, or all), oldest first, grouped by "emp_code|date".
export async function changesForMonth(month: number, year: number, empCode?: string): Promise<Record<string, any[]>> {
  await ensureChangesTable();
  const rows = await query<RowDataPacket[]>(
    `SELECT emp_code, DATE_FORMAT(att_date, '%Y-%m-%d') AS d, source, old_in, old_out, old_status, new_in, new_out, new_status, changed_by, reason, DATE_FORMAT(changed_at, '%Y-%m-%d %H:%i') AS at
     FROM attendance_changes WHERE MONTH(att_date) = ? AND YEAR(att_date) = ? ${empCode ? 'AND emp_code = ?' : ''} ORDER BY changed_at ASC`,
    empCode ? [month, year, empCode] : [month, year]
  );
  const out: Record<string, any[]> = {};
  for (const r of rows) (out[`${r.emp_code}|${r.d}`] ||= []).push({ source: r.source, from: { in: r.old_in, out: r.old_out, status: r.old_status }, to: { in: r.new_in, out: r.new_out, status: r.new_status }, by: r.changed_by, reason: r.reason, at: r.at });
  return out;
}

// Is this employee's month verified (locked)?
export async function monthVerified(empCode: string, month: number, year: number): Promise<boolean> {
  const r = await query<RowDataPacket[]>('SELECT id FROM attendance_summary WHERE employee_code=? AND MONTH(attendance_from_date)=? AND YEAR(attendance_from_date)=? AND is_verified=1 LIMIT 1', [empCode, month, year]);
  return r.length > 0;
}

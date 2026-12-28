// @ts-nocheck
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { uuidv4 } from './utils';

// The month's Salary Sheet is checked by the Admin before payslips are made:
//   HR presses "Send to Admin"  -> SENT (the sheet is locked while it is with the Admin)
//   the Admin approves or sends it back with a note -> APPROVED / REJECTED, and it is with HR again
// One row per company and month.
let ready = false;
export async function ensureSheetApprovals() {
  if (ready) return;
  await execute(`CREATE TABLE IF NOT EXISTS salary_sheet_approvals (
    id CHAR(36) PRIMARY KEY, company_id CHAR(36) NULL, month INT NOT NULL, year INT NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'SENT',
    sent_by VARCHAR(190) NULL, sent_at DATETIME NULL, sent_note VARCHAR(500) NULL,
    decided_by VARCHAR(190) NULL, decided_at DATETIME NULL, decision_note VARCHAR(500) NULL,
    UNIQUE KEY uq_sheet_appr (company_id, month, year)
  )`);
  ready = true;
}

export interface SheetApproval { status: '' | 'SENT' | 'APPROVED' | 'REJECTED'; sent_by: string; sent_at: string; sent_note: string; decided_by: string; decided_at: string; decision_note: string }

export async function getSheetApproval(month: number, year: number): Promise<SheetApproval> {
  await ensureSheetApprovals();
  const r = (await query<RowDataPacket[]>(
    "SELECT status, sent_by, DATE_FORMAT(sent_at, '%Y-%m-%d %H:%i') AS sent_at, sent_note, decided_by, DATE_FORMAT(decided_at, '%Y-%m-%d %H:%i') AS decided_at, decision_note FROM salary_sheet_approvals WHERE month = ? AND year = ?",
    [month, year]))[0];
  return r ? { status: r.status, sent_by: r.sent_by || '', sent_at: r.sent_at || '', sent_note: r.sent_note || '', decided_by: r.decided_by || '', decided_at: r.decided_at || '', decision_note: r.decision_note || '' }
    : { status: '', sent_by: '', sent_at: '', sent_note: '', decided_by: '', decided_at: '', decision_note: '' };
}

export async function sendSheetToAdmin(month: number, year: number, by: string, note: string) {
  await ensureSheetApprovals();
  const cur = await getSheetApproval(month, year);
  if (cur.status === 'SENT') throw new Error('This sheet is already with the Admin');
  if (cur.status) {
    await execute("UPDATE salary_sheet_approvals SET status='SENT', sent_by=?, sent_at=NOW(), sent_note=?, decided_by=NULL, decided_at=NULL, decision_note=NULL WHERE month=? AND year=?", [by, note || null, month, year]);
  } else {
    await execute("INSERT INTO salary_sheet_approvals (id, month, year, status, sent_by, sent_at, sent_note) VALUES (?,?,?,'SENT',?,NOW(),?)", [uuidv4(), month, year, by, note || null]);
  }
}

export async function decideSheet(month: number, year: number, approve: boolean, by: string, note: string) {
  await ensureSheetApprovals();
  const cur = await getSheetApproval(month, year);
  if (cur.status !== 'SENT') throw new Error('This sheet is not waiting for the Admin');
  await execute("UPDATE salary_sheet_approvals SET status=?, decided_by=?, decided_at=NOW(), decision_note=? WHERE month=? AND year=?", [approve ? 'APPROVED' : 'REJECTED', by, note || null, month, year]);
}

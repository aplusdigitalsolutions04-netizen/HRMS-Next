// What is handed over together with an assigned asset: other items (with a serial number when they have one), mail IDs with
// their passwords, and the PIN / password that starts the device. Passwords and PINs are stored encrypted and are only sent to
// the browser one at a time, when someone who manages assets presses Show.
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { uuidv4 } from './utils';
import { encryptSecret, decryptSecret } from './mailbox';

export const HANDOVER_KINDS = ['item', 'mail', 'device'];

let ready: Promise<void> | null = null;
export function ensureHandoverTable() {
  if (!ready) ready = execute(`CREATE TABLE IF NOT EXISTS asset_handover_items (
    id CHAR(36) NOT NULL PRIMARY KEY, assignment_id CHAR(36) NOT NULL, kind VARCHAR(10) NOT NULL, name VARCHAR(150) NOT NULL,
    serial_no VARCHAR(120) NULL, secret TEXT NULL, sort INT NOT NULL DEFAULT 0, updated_by VARCHAR(190) NULL, updated_at DATETIME NOT NULL,
    KEY idx_handover_assignment (assignment_id)
  )`).then(() => undefined).catch((e) => { ready = null; throw e; });
  return ready;
}

export type HandoverItem = { id?: string; kind: string; name: string; serial_no: string; secret: string };

// The rows typed in the form. Empty rows are dropped; a row with a serial number or a password but no name is refused.
export function cleanHandover(list: any): { items: HandoverItem[]; error?: string } {
  if (list === undefined || list === null) return { items: [] };
  if (!Array.isArray(list) || list.length > 40) return { items: [], error: 'Too many items' };
  const items: HandoverItem[] = [];
  for (const r of list) {
    const kind = HANDOVER_KINDS.includes(r?.kind) ? r.kind : 'item';
    const name = String(r?.name || '').trim().slice(0, 150), serial = kind === 'item' ? String(r?.serial_no || '').trim().slice(0, 120) : '';
    const secret = kind === 'item' ? '' : String(r?.secret || '').slice(0, 200);
    if (!name) {
      if (serial || secret) return { items: [], error: kind === 'item' ? 'Type the name of the item that has this serial number' : kind === 'mail' ? 'Type the mail ID for the password' : 'Say what the PIN or password is for' };
      continue;
    }
    items.push({ id: r?.id ? String(r.id) : undefined, kind, name, serial_no: serial, secret });
  }
  return { items };
}

// Replaces the list of one assignment. A password left empty on a row that already had one keeps the saved one.
export async function saveHandover(assignmentId: string, items: HandoverItem[], by: string) {
  await ensureHandoverTable();
  const old = await query<RowDataPacket[]>('SELECT id, secret FROM asset_handover_items WHERE assignment_id = ?', [assignmentId]);
  const saved = new Map(old.map(o => [String(o.id), o.secret]));
  await execute('DELETE FROM asset_handover_items WHERE assignment_id = ?', [assignmentId]);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const keep = it.id && saved.has(it.id);
    const secret = it.secret ? encryptSecret(it.secret) : (keep && it.kind !== 'item' ? saved.get(it.id!) ?? null : null);
    await execute('INSERT INTO asset_handover_items (id, assignment_id, kind, name, serial_no, secret, sort, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,NOW())',
      [keep ? it.id : uuidv4(), assignmentId, it.kind, it.name, it.serial_no || null, secret, i, by]);
  }
}

export async function listHandover(assignmentId: string) {
  await ensureHandoverTable();
  return query<RowDataPacket[]>("SELECT id, kind, name, serial_no, (secret IS NOT NULL AND secret <> '') AS has_secret FROM asset_handover_items WHERE assignment_id = ? ORDER BY sort", [assignmentId]);
}

export async function readHandoverSecret(assignmentId: string, itemId: string): Promise<{ name: string; secret: string } | null> {
  await ensureHandoverTable();
  const r = (await query<RowDataPacket[]>('SELECT name, secret FROM asset_handover_items WHERE id = ? AND assignment_id = ?', [itemId, assignmentId]))[0];
  return r ? { name: r.name, secret: decryptSecret(r.secret || '') } : null;
}

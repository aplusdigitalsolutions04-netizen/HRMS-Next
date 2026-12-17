// @ts-nocheck
// The kinds of attendance correction an employee can ask for (Masters > Correction Types). HR can add more.
//   mode 'both'    the employee gives the in time and the out time; an approved request corrects that day's attendance (Missed punch)
//   mode 'single'  the employee gives one time (its name is time_label: "Arrived at", "Left at" ...); an approved request is recorded as approved,
//                  the attendance is not changed (Late coming)
import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { uuidv4 } from './utils';

export interface CorrectionType { id: string; name: string; mode: 'both' | 'single'; time_label: string; is_system: number; is_active: number; sort_order: number }

let ready = false;
export async function ensureCorrectionTypes() {
  if (ready) return;
  await execute(`CREATE TABLE IF NOT EXISTS correction_types (
    id VARCHAR(36) PRIMARY KEY, name VARCHAR(60) NOT NULL, mode VARCHAR(10) NOT NULL DEFAULT 'both', time_label VARCHAR(40) NOT NULL DEFAULT '',
    is_system TINYINT NOT NULL DEFAULT 0, is_active TINYINT NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0, UNIQUE KEY uq_corr_type_name (name)
  )`);
  const n = await query<RowDataPacket[]>('SELECT COUNT(*) AS c FROM correction_types');
  if (Number(n[0].c) === 0) {
    await execute('INSERT INTO correction_types (id, name, mode, time_label, is_system, is_active, sort_order) VALUES (?,?,?,?,1,1,1), (?,?,?,?,1,1,2)',
      [uuidv4(), 'Missed punch', 'both', '', uuidv4(), 'Late coming', 'single', 'Arrived at']);
  }
  ready = true;
}

export async function getCorrectionTypes(activeOnly = false): Promise<CorrectionType[]> {
  await ensureCorrectionTypes();
  const rows = await query<RowDataPacket[]>(`SELECT * FROM correction_types ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY sort_order, name`);
  return rows.map(r => ({ id: r.id, name: r.name, mode: r.mode === 'single' ? 'single' : 'both', time_label: r.time_label || '', is_system: Number(r.is_system), is_active: Number(r.is_active), sort_order: Number(r.sort_order) }));
}

// what a stored request_type name means; a name the master no longer has still works (Late coming is one time, anything else two)
export function infoOf(types: CorrectionType[], name: string): { mode: 'both' | 'single'; time_label: string } {
  const t = types.find(x => x.name === name);
  if (t) return { mode: t.mode, time_label: t.time_label || 'Time' };
  return name === 'Late coming' ? { mode: 'single', time_label: 'Arrived at' } : { mode: 'both', time_label: '' };
}
export const mailKindOf = (mode: string) => (mode === 'single' ? 'late_coming' : 'missed_punch');

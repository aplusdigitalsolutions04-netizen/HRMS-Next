// @ts-nocheck
import { query } from './db';
import { RowDataPacket } from 'mysql2';

// The attendance statuses a leave day is saved with (Masters > Leave Allocation). Casual Leave, its half day and Unpaid Leave unless HR picks other statuses.
export interface LeaveCodes { paid: string; paidHalf: string; unpaid: string }
const DEFAULTS: LeaveCodes = { paid: 'CL', paidHalf: 'CL/2', unpaid: 'UPL' };
const KEYS: Record<keyof LeaveCodes, string> = { paid: 'leave_code_paid', paidHalf: 'leave_code_paid_half', unpaid: 'leave_code_unpaid' };

export async function getLeaveCodes(): Promise<LeaveCodes> {
  const out = { ...DEFAULTS };
  try {
    const rows = await query<RowDataPacket[]>(`SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN (${Object.values(KEYS).map(() => '?').join(',')})`, Object.values(KEYS));
    for (const r of rows) {
      const k = (Object.keys(KEYS) as (keyof LeaveCodes)[]).find(x => KEYS[x] === r.setting_key);
      const v = String(r.setting_value || '').trim();
      if (k && v) out[k] = v;
    }
  } catch { /* the defaults */ }
  return out;
}
export const LEAVE_CODE_KEYS = KEYS;

// The order in which the leave days of a year are given the paid leave: 'date' = the earliest day first (whenever the leave was approved),
// 'approval' = the leave that was approved first gets it.
export async function getLeaveAllocOrder(): Promise<'date' | 'approval'> {
  try {
    const r = await query<RowDataPacket[]>("SELECT setting_value FROM system_settings WHERE setting_key = 'leave_alloc_order'");
    return String(r[0]?.setting_value || '') === 'approval' ? 'approval' : 'date';
  } catch { return 'date'; }
}

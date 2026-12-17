// @ts-nocheck
import { query } from '@/lib/db';

// The ids the outside world sees for leave requests, as random guids instead of 1, 2, 3 ... Inside the database the request keeps its
// number id (the approval steps and the leave calculations are tied to it), so a guid from a URL or a form is turned into that number
// first, and the rest of the code stays as it was.
export async function leaveIdOf(pub: any): Promise<number | null> {
  const g = String(pub || '');
  if (!/^[0-9a-f-]{36}$/i.test(g)) return null;
  const r = (await query<any[]>('SELECT id FROM leave_requests WHERE guid = ? LIMIT 1', [g]))[0];
  return r ? Number(r.id) : null;
}

// A row (or a list of rows) of leave_requests as it is sent out: the guid takes the place of the number id.
export function publicLeave<T = any>(row: T): T;
export function publicLeave(row: any): any {
  if (Array.isArray(row)) return row.map(publicLeave);
  if (!row || typeof row !== 'object') return row;
  const { guid, ...rest } = row;
  return guid ? { ...rest, id: guid } : rest;
}

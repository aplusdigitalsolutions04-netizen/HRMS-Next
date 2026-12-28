// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';
import { cleanHandover, saveHandover, listHandover, readHandoverSecret } from '@/lib/asset-handover';

// the asset is read first (it is limited to the company), and only an assignment of that asset can be opened
async function find(req: NextRequest, id: string, assignmentId: string) {
  const asset = (await query<RowDataPacket[]>('SELECT id, asset_tag FROM assets WHERE id = ?', [id]))[0];
  if (!asset) return { error: jsonError('Asset not found', 404) };
  const a = assignmentId
    ? (await query<RowDataPacket[]>('SELECT id, returned_on FROM asset_assignments WHERE id = ? AND asset_id = ?', [assignmentId, id]))[0]
    : (await query<RowDataPacket[]>('SELECT id, returned_on FROM asset_assignments WHERE asset_id = ? AND returned_on IS NULL', [id]))[0];
  if (!a) return { error: jsonError('This asset is not assigned to anyone', 409) };
  return { asset, assignment: a };
}

// GET ?assignment_id= (without it: the current one). &reveal=<item id> gives that one password / PIN (manage_assets only, and it is recorded).
async function GET_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const manage = checkPermission(user, 'manage_assets');
    if (user.type !== 'admin' || !(manage || checkPermission(user, 'view_assets'))) return jsonError('Insufficient permissions', 403);
    const { id } = await params;
    const sp = new URL(req.url).searchParams;
    const f = await find(req, id, sp.get('assignment_id') || '');
    if (f.error) return f.error;
    const reveal = sp.get('reveal');
    if (reveal) {
      if (!manage) return jsonError('Insufficient permissions', 403);
      const r = await readHandoverSecret(f.assignment.id, reveal);
      if (!r) return jsonError('Not found', 404);
      await auditFrom(user, 'asset_password_viewed', 'asset', id, { asset_tag: f.asset.asset_tag, of: r.name });
      return jsonSuccess({ value: r.secret });
    }
    return jsonSuccess({ assignment_id: f.assignment.id, returned: !!f.assignment.returned_on, items: await listHandover(f.assignment.id) });
  } catch (e: any) { return jsonError(e, 500); }
}

// Change what is with the current holder (an asset that was returned keeps its record as it is).
async function PUT_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin' || !checkPermission(user, 'manage_assets')) return jsonError('Insufficient permissions', 403);
    const { id } = await params;
    const b = await req.json();
    const f = await find(req, id, '');
    if (f.error) return f.error;
    const { items, error } = cleanHandover(b.items);
    if (error) return jsonError(error, 422);
    await saveHandover(f.assignment.id, items, user.email);
    await auditFrom(user, 'asset_handover_updated', 'asset', id, { asset_tag: f.asset.asset_tag, items: items.length });
    return jsonSuccess({ message: 'Saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const PUT = withApiLog(PUT_handler);

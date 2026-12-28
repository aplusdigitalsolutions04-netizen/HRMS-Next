// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { randomUUID } from 'crypto';
import { RowDataPacket } from 'mysql2';
import { cleanAnnouncement, notifyEmployees, mailAnnouncement, announcementRecipients, announcementTemplate } from '@/lib/announcements';

// Notices for the home page. Everyone signed in reads the ones that are running today; HR with "Post Announcements" manages them.
// GET            running notices (pinned first, newest next)
// GET ?all=1     every notice, for the people who manage them
// POST { title, body, is_pinned, starts_on, expires_on }
const canManage = (u: any) => u.type === 'admin' && checkPermission(u, 'manage_announcements');
const COLS = `guid AS id, title, body, is_pinned, DATE_FORMAT(starts_on, '%Y-%m-%d') AS starts_on, DATE_FORMAT(expires_on, '%Y-%m-%d') AS expires_on, created_by, created_at, audience`;

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (new URL(req.url).searchParams.get('all') === '1') {
      if (!canManage(user)) return jsonError('Insufficient permissions', 403);
      const rows = await query<RowDataPacket[]>(`SELECT ${COLS} FROM announcements ORDER BY is_pinned DESC, created_at DESC LIMIT 300`);
      return jsonSuccess({ announcements: rows });
    }
    if (new URL(req.url).searchParams.get('template') === '1') {
      if (!canManage(user)) return jsonError('Insufficient permissions', 403);
      const co = await query<RowDataPacket[]>('SELECT company_name FROM company_settings LIMIT 1');
      return jsonSuccess({ template: await announcementTemplate(), company_name: co[0]?.company_name || '' });
    }
    if (new URL(req.url).searchParams.get('recipients') === '1') return jsonSuccess({ recipients: (await announcementRecipients()).length });
    // an employee sees the notices for everybody and those that name them; staff see all that are running
    const who = user.type === 'employee' ? ` AND (audience IS NULL OR audience = '' OR audience LIKE ?)` : '';
    const rows = await query<RowDataPacket[]>(
      `SELECT ${COLS} FROM announcements WHERE (starts_on IS NULL OR starts_on <= CURDATE()) AND (expires_on IS NULL OR expires_on >= CURDATE())${who}
       ORDER BY is_pinned DESC, created_at DESC LIMIT 20`, user.type === 'employee' ? [`%"${String(user.id).replace(/[%_"]/g, '')}"%`] : []);
    return jsonSuccess({ announcements: rows.map(r => ({ ...r, audience: undefined, for_count: r.audience ? (() => { try { return JSON.parse(r.audience).length; } catch { return 0; } })() : 0 })) });
  } catch (e: any) { return jsonError(e, 500); }
}

async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!canManage(user)) return jsonError('Insufficient permissions', 403);
    const body: any = await req.json().catch(() => ({}));
    const c: any = cleanAnnouncement(body);
    if (c.error) return jsonError(c.error, 422);
    const guid = randomUUID();
    const r: any = await execute('INSERT INTO announcements (guid, title, body, is_pinned, starts_on, expires_on, created_by, audience) VALUES (?,?,?,?,?,?,?,?)',
      [guid, c.title, c.body, c.pinned, c.starts, c.expires, user.name || user.email || null, c.audience]);
    // the employees are told: a notification for each, and (when HR chose it) one mail to all of them together
    const b: any = body;
    const notified = await notifyEmployees(r.insertId, c.title, c.audienceIds).catch(() => 0);
    let mail: any = null;
    if (b.send_mail) mail = await mailAnnouncement(c.title, c.body, { id: user.id, type: user.type }, c.audienceIds).catch((e: any) => ({ sent: 0, error: e?.message || 'The mail could not be sent' }));
    return jsonSuccess({ id: guid, notified, mail, message: 'Announcement posted.' }, 201);
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

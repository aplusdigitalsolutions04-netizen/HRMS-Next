// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { getAccounts } from '@/lib/mailbox';
import { requestsSender, setSettingValue, hrRecipients, parseAddressList, REQUESTS_ACCOUNT_KEY, REQUESTS_TO_KEY } from '@/lib/request-mail';
import { auditFrom } from '@/lib/audit';

// The mailbox of the employee requests. HR connects an email on My Mail and marks it here; every mail about a leave, WFH, missed punch or
// late coming request (the employee applied, HR approved or rejected) is sent from it, so no employee needs a mailbox of their own.
// The mails to HR go to the addresses HR set (the HR admins' own addresses until set).
//   GET -> { account: { id, sender_email } | null, ready, to, default_to }
//   PUT { account_id?: string | '' , to?: string }   account_id of one of the caller's own connected emails ('' clears it); to: addresses (comma)
const canManage = (u: any) => u && u.type === 'admin' && (checkPermission(u, 'settings_communication') || u.role === 'ADMIN');

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return jsonError('Insufficient permissions', 403);
    const s = await requestsSender();
    let account = null;
    if (s) account = (await query<RowDataPacket[]>('SELECT id, sender_email, sender_name FROM user_email_accounts WHERE id = ?', [s.accountId]))[0] || null;
    const to = String((await query<RowDataPacket[]>("SELECT setting_value FROM system_settings WHERE setting_key = ?", [REQUESTS_TO_KEY]))[0]?.setting_value || '');
    const hr = await query<RowDataPacket[]>('SELECT DISTINCT email FROM hr_admins WHERE email IS NOT NULL AND is_active = 1');
    return jsonSuccess({ account, ready: !!account, to, default_to: hr.map(r => r.email).join(', '), can_manage: canManage(user) });
  } catch (e: any) { return jsonError(e, 500); }
}

async function PUT_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (!canManage(user)) return jsonError('Insufficient permissions', 403);
    const b = await req.json();
    if (b.account_id !== undefined) {
      const id = String(b.account_id || '');
      if (id) {
        const mine = (await getAccounts(user)).find(a => String(a.id) === id);
        if (!mine) return jsonError('That email is not connected to your account', 422);
      }
      await setSettingValue(REQUESTS_ACCOUNT_KEY, id);
      await auditFrom(user, 'requests_mail_account_changed', 'settings', 'requests_mail', { account_id: id || null });
    }
    if (b.to !== undefined) {
      const p = parseAddressList(b.to);
      if (p.bad) return jsonError(`"${p.bad}" is not a valid email address`, 422);
      await setSettingValue(REQUESTS_TO_KEY, p.list.join(','));
      await auditFrom(user, 'requests_mail_to_changed', 'settings', 'requests_mail', { to: p.list });
    }
    return jsonSuccess({ message: 'Saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const PUT = withApiLog(PUT_handler);

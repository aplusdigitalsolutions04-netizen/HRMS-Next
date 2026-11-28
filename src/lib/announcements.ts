import { query, execute } from './db';
import { RowDataPacket } from 'mysql2';
import { sendEmailDetailed } from './email';
import { plainToHtml } from './mail-format';

// Checks what HR typed for a notice and returns clean values (or { error }).
export function cleanAnnouncement(b: any) {
  const title = String(b.title || '').trim().slice(0, 150);
  if (!title) return { error: 'Please write a title' };
  const date = (v: any) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const starts = date(b.starts_on), expires = date(b.expires_on);
  if (starts && expires && expires < starts) return { error: 'The end date is before the start date' };
  // who it is for: every employee (no list), or the employees picked
  const ids = Array.isArray(b.audience) ? [...new Set(b.audience.map((x: any) => String(x || '').trim()).filter((x: string) => /^[0-9a-f-]{8,40}$/i.test(x)))].slice(0, 500) : [];
  if (b.audience_mode === 'selected' && !ids.length) return { error: 'Pick the employees this notice is for, or choose all employees' };
  return { title, body: String(b.body || '').trim().slice(0, 5000) || null, pinned: b.is_pinned ? 1 : 0, starts, expires, audience: b.audience_mode === 'selected' ? JSON.stringify(ids) : null, audienceIds: b.audience_mode === 'selected' ? ids : [] };
}


// The people a notice goes to: employees who are working here and have a real email address (the made-up ones of imported employees are left out).
export async function announcementRecipients(only: string[] = []): Promise<{ id: string; email: string }[]> {
  const pick = only.length ? ` AND id IN (${only.map(() => '?').join(',')})` : '';
  const rows = await query<RowDataPacket[]>(`SELECT id, email_id FROM employees WHERE is_deleted = 0 AND status = 'active' AND email_id IS NOT NULL AND email_id <> ''${pick}`, only);
  return rows.filter(r => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(r.email_id)) && !/@placeholder\.local$|\.(local|invalid|test|example)$/i.test(String(r.email_id))).map(r => ({ id: String(r.id), email: String(r.email_id) }));
}

// A notification in the bell of every working employee (the notice itself is on the home page of the employee portal).
export async function notifyEmployees(announcementId: any, title: string, only: string[] = []): Promise<number> {
  const pick = only.length ? ` AND id IN (${only.map(() => '?').join(',')})` : '';
  const r: any = await execute(
    `INSERT INTO notifications (title, message, category, reference_id, is_read, created_at, user_id, is_company_wide) SELECT ?, ?, 'announcement', ?, 0, NOW(), id, 0 FROM employees WHERE is_deleted = 0 AND status = 'active'${pick}`,
    [`Notice: ${title}`.slice(0, 190), 'A new announcement is on your home page.', String(announcementId), ...only]
  );
  return Number(r?.affectedRows) || 0;
}

// One mail to everybody at once: it goes to the sender's own address and every employee is in Bcc, so nobody sees the others' addresses.
// Sent in groups, so a long list does not hit the mail server's limit. Returns how many addresses were mailed and the first error, if any.
export async function mailAnnouncement(title: string, body: string | null, asUser?: any, only: string[] = []): Promise<{ sent: number; error?: string }> {
  const list = (await announcementRecipients(only)).map(x => x.email);
  if (!list.length) return { sent: 0, error: 'No employee has a real email address' };
  const html = plainToHtml(`${title}\n\n${body || ''}`.trim(), true);
  let sent = 0, error = '';
  for (let i = 0; i < list.length; i += 40) {
    const group = list.slice(i, i + 40);
    const smtp = (await query<RowDataPacket[]>('SELECT sender_email FROM smtp_settings LIMIT 1').catch(() => []))[0];
    const to = String(smtp?.sender_email || group[0]);
    const r = await sendEmailDetailed(to, `Announcement: ${title}`, html, { bcc: group.join(','), asUser });
    if (r.success) sent += group.length; else if (!error) error = r.error || 'The mail could not be sent';
  }
  return { sent, error: error || undefined };
}

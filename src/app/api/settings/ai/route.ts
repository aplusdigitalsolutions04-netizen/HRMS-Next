// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, uuidv4 } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { auditFrom } from '@/lib/audit';
import { encryptSecret, decryptSecret } from '@/lib/mailbox';
import { AI_FEATURES, USD_INR, ensureAiTables, cleanBaseUrl, aiChat } from '@/lib/ai';
import { getConfig } from '@/lib/app-config';

// AI API keys and the tokens used. Admin only. A saved key is never sent back to the browser.
async function admin(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return { error: jsonError('Not authenticated', 401) };
  if (user.type !== 'admin' || user.role !== 'ADMIN') return { error: jsonError('Only the Admin can see this', 403) };
  await ensureAiTables();
  return { user };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function GET_handler(req: NextRequest) {
  try {
    const a = await admin(req);
    if (a.error) return a.error;
    const sp = new URL(req.url).searchParams;
    const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = new Date();
    const from = DATE.test(sp.get('from') || '') ? sp.get('from') : day(new Date(now.getFullYear(), now.getMonth(), 1));
    const to = DATE.test(sp.get('to') || '') ? sp.get('to') : day(now);
    const where = 'WHERE created_at >= ? AND created_at < DATE_ADD(?, INTERVAL 1 DAY)', range = [from, to];
    const sums = 'COUNT(*) AS calls, COALESCE(SUM(ok = 0),0) AS failed, COALESCE(SUM(prompt_tokens),0) AS input, COALESCE(SUM(completion_tokens),0) AS output, COALESCE(SUM(total_tokens),0) AS total, COALESCE(SUM(cost_usd),0) AS cost, COALESCE(SUM(cost_usd IS NULL),0) AS unpriced';
    const [total, byFeature, byModel, byUser, recent, rows] = await Promise.all([
      query<RowDataPacket[]>(`SELECT ${sums} FROM ai_usage ${where}`, range),
      query<RowDataPacket[]>(`SELECT feature AS name, ${sums} FROM ai_usage ${where} GROUP BY feature ORDER BY total DESC`, range),
      query<RowDataPacket[]>(`SELECT CONCAT(provider, ' - ', model) AS name, ${sums} FROM ai_usage ${where} GROUP BY provider, model ORDER BY total DESC`, range),
      query<RowDataPacket[]>(`SELECT COALESCE(user_email, '-') AS name, ${sums} FROM ai_usage ${where} GROUP BY user_email ORDER BY total DESC`, range),
      query<RowDataPacket[]>(`SELECT id, DATE_FORMAT(created_at, '%d %b %Y, %h:%i %p') AS at, feature, provider, model, prompt_tokens AS input, completion_tokens AS output, total_tokens AS total, cost_usd AS cost, ok, error, user_email FROM ai_usage ${where} ORDER BY created_at DESC LIMIT 50`, range),
      query<RowDataPacket[]>('SELECT id, name, base_url, model, api_key, is_active FROM ai_providers ORDER BY name'),
    ]);
    const label = (r: any) => AI_FEATURES[r] || r;
    const saved = await query<RowDataPacket[]>('SELECT model, input_per_m, output_per_m FROM ai_prices');
    const usedModels = await query<RowDataPacket[]>('SELECT DISTINCT model FROM ai_usage');
    const models = [...new Set([String((await getConfig()).resume_model), ...rows.map(r => r.model), ...usedModels.map(r => r.model), ...saved.map(r => r.model)])].filter(m => m !== USD_INR);
    const priceOf = new Map(saved.map(r => [r.model, r]));
    return jsonSuccess({
      from, to, total: total[0],
      by_feature: byFeature.map(r => ({ ...r, name: label(r.name) })), by_model: byModel, by_user: byUser,
      recent: recent.map(r => ({ ...r, feature: label(r.feature) })),
      providers: rows.map(({ api_key, ...p }) => ({ ...p, key_end: String(decryptSecret(api_key)).slice(-4) })),
      server_key: !!process.env.OPENAI_API_KEY,
      usd_inr: Number(priceOf.get(USD_INR)?.input_per_m) || null,
      prices: models.map(m => ({ model: m, input: priceOf.has(m) ? Number(priceOf.get(m).input_per_m) : null, output: priceOf.has(m) ? Number(priceOf.get(m).output_per_m) : null })),
    });
  } catch (e: any) { return jsonError(e, 500); }
}

// { action: 'price', model, input, output } sets a model's rate in dollars per 10 lakh tokens; { action: 'rate', usd_inr } the rupees of a dollar.
// { name, base_url, model, api_key } adds one; with id it changes it. { action: 'use', id } (id '' = the server key), { action: 'test', id }.
async function POST_handler(req: NextRequest) {
  try {
    const a = await admin(req);
    if (a.error) return a.error;
    const user = a.user;
    const b = await req.json().catch(() => ({}));
    const id = String(b.id || '');
    const old = id ? (await query<RowDataPacket[]>('SELECT * FROM ai_providers WHERE id = ?', [id]))[0] : null;
    if (id && !old) return jsonError('That API key is not there any more', 404);

    const money = (v: any) => (v === '' || v === null || v === undefined ? NaN : Number(v));
    if (b.action === 'price') {
      const model = String(b.model || '').trim().slice(0, 100), input = money(b.input), output = money(b.output);
      if (!model || model === USD_INR || !(input >= 0 && input <= 10000) || !(output >= 0 && output <= 10000)) return jsonError('Type both rates (0 for a free model)', 422);
      await execute('INSERT INTO ai_prices (model, input_per_m, output_per_m) VALUES (?,?,?) ON DUPLICATE KEY UPDATE input_per_m = VALUES(input_per_m), output_per_m = VALUES(output_per_m)', [model, input, output]);
      // calls made while there was no rate get it now; calls already priced keep what they cost then
      await execute('UPDATE ai_usage SET cost_usd = (prompt_tokens * ? + completion_tokens * ?) / 1000000 WHERE model = ? AND cost_usd IS NULL', [input, output, model]);
      await auditFrom(user, 'ai_price_saved', 'ai_price', model, { input, output });
      return jsonSuccess({ message: 'Rate saved' });
    }
    if (b.action === 'rate') {
      const rate = money(b.usd_inr);
      if (b.usd_inr === '') await execute('DELETE FROM ai_prices WHERE model = ?', [USD_INR]);
      else if (!(rate > 0 && rate < 1000)) return jsonError('Type the rupees for one dollar', 422);
      else await execute('INSERT INTO ai_prices (model, input_per_m, output_per_m) VALUES (?,?,0) ON DUPLICATE KEY UPDATE input_per_m = VALUES(input_per_m)', [USD_INR, rate]);
      return jsonSuccess({ message: 'Saved' });
    }

    if (b.action === 'use') {
      await execute('UPDATE ai_providers SET is_active = 0');
      if (id) await execute('UPDATE ai_providers SET is_active = 1 WHERE id = ?', [id]);
      await auditFrom(user, 'ai_key_selected', 'ai_provider', id || 'server', { name: old?.name || 'Server key' });
      return jsonSuccess({ message: `${old?.name || 'The server key'} is used now` });
    }
    if (b.action === 'test') {
      try {
        await aiChat('test', { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Reply with the word OK.' }], max_tokens: 5 }, user.email, id || undefined);
        return jsonSuccess({ message: 'The key works' });
      } catch (e: any) {
        return jsonError(Number(e?.status) === 401 ? 'The service did not accept this API key' : `The service could not be used${e?.status ? ` (answer ${e.status})` : ''}. Check the address, the model name and the balance.`, 422);
      }
    }

    const name = String(b.name || '').trim().slice(0, 80), model = String(b.model || '').trim().slice(0, 100), key = String(b.api_key || '').trim();
    if (!name) return jsonError('Give it a name', 422);
    if (!model) return jsonError('Type the model name', 422);
    let baseUrl: string;
    try { baseUrl = await cleanBaseUrl(b.base_url); } catch (e: any) { return jsonError(e.message, 422); }
    if (key.length > 500) return jsonError('That API key is too long', 422);
    // a saved key is only ever sent to the address it was typed for
    if (!key && (!old || old.base_url !== baseUrl)) return jsonError(old ? 'Type the API key again, because the address has changed' : 'Paste the API key', 422);

    if (old) {
      await execute('UPDATE ai_providers SET name = ?, base_url = ?, model = ?, api_key = ?, updated_by = ?, updated_at = NOW() WHERE id = ?',
        [name, baseUrl, model, key ? encryptSecret(key) : old.api_key, user.email, id]);
    } else {
      await execute('INSERT INTO ai_providers (id, name, base_url, model, api_key, is_active, updated_by, updated_at) VALUES (?,?,?,?,?,0,?,NOW())',
        [uuidv4(), name, baseUrl, model, encryptSecret(key), user.email]);
    }
    await auditFrom(user, old ? 'ai_key_updated' : 'ai_key_added', 'ai_provider', id || name, { name, base_url: baseUrl, model });
    return jsonSuccess({ message: 'Saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

async function DELETE_handler(req: NextRequest) {
  try {
    const a = await admin(req);
    if (a.error) return a.error;
    const id = new URL(req.url).searchParams.get('id') || '';
    const old = (await query<RowDataPacket[]>('SELECT name FROM ai_providers WHERE id = ?', [id]))[0];
    if (!old) return jsonError('Not found', 404);
    await execute('DELETE FROM ai_providers WHERE id = ?', [id]);
    await auditFrom(a.user, 'ai_key_deleted', 'ai_provider', id, { name: old.name });
    return jsonSuccess({ message: 'Deleted' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);
export const DELETE = withApiLog(DELETE_handler);

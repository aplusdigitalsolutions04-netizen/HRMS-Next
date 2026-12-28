// Every call to an AI service goes through here: it picks the API key in use (one added on Settings > AI & Tokens, else the
// OPENAI_API_KEY of the server) and writes down how many tokens the call used, for which work and by whom.
// Any service with an OpenAI-compatible API can be added (OpenAI, Google Gemini, Groq, OpenRouter ...).
import OpenAI from 'openai';
import { RowDataPacket } from 'mysql2';
import { query, execute } from './db';
import { uuidv4 } from './utils';
import { decryptSecret, assertPublicHost } from './mailbox';

export const AI_FEATURES: Record<string, string> = {
  resume: 'Resume reading (Recruitment)',
  email_template: 'Email template from a file',
  test: 'Connection test',
};
export const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

let ready: Promise<void> | null = null;
export function ensureAiTables() {
  if (!ready) ready = (async () => {
    await execute(`CREATE TABLE IF NOT EXISTS ai_providers (
      id CHAR(36) NOT NULL PRIMARY KEY, name VARCHAR(80) NOT NULL, base_url VARCHAR(255) NOT NULL, model VARCHAR(100) NOT NULL,
      api_key TEXT NOT NULL, is_active TINYINT NOT NULL DEFAULT 0, updated_by VARCHAR(190) NULL, updated_at DATETIME NOT NULL)`);
    await execute(`CREATE TABLE IF NOT EXISTS ai_usage (
      id CHAR(36) NOT NULL PRIMARY KEY, created_at DATETIME NOT NULL, feature VARCHAR(40) NOT NULL, provider VARCHAR(80) NOT NULL, model VARCHAR(100) NOT NULL,
      prompt_tokens INT NOT NULL DEFAULT 0, completion_tokens INT NOT NULL DEFAULT 0, total_tokens INT NOT NULL DEFAULT 0,
      ok TINYINT NOT NULL DEFAULT 1, error VARCHAR(300) NULL, user_email VARCHAR(190) NULL, KEY idx_ai_usage_time (created_at))`);
    const has = await query<RowDataPacket[]>("SHOW COLUMNS FROM ai_usage LIKE 'cost_usd'");
    if (!has.length) await execute('ALTER TABLE ai_usage ADD COLUMN cost_usd DECIMAL(14,8) NULL');
    // the rate of a model in US dollars for 10 lakh (1 million) tokens; the services bill in dollars
    await execute('CREATE TABLE IF NOT EXISTS ai_prices (model VARCHAR(100) NOT NULL PRIMARY KEY, input_per_m DECIMAL(12,4) NOT NULL, output_per_m DECIMAL(12,4) NOT NULL)');
    await execute("INSERT IGNORE INTO ai_prices (model, input_per_m, output_per_m) VALUES ('gpt-4o-mini', 0.15, 0.60)");
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

// The address of a service: https, and not a machine inside our own network (a local test service is allowed outside production).
export async function cleanBaseUrl(value: any): Promise<string> {
  const text = String(value || '').trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
  let u: URL;
  try { u = new URL(text); } catch { throw new Error('The API address does not look right. It starts with https://'); }
  const localTest = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !localTest) throw new Error('The API address must start with https://');
  if (u.username || u.password || u.search) throw new Error('The API address must not hold a key or password');
  await assertPublicHost(u.hostname);
  return text;
}

// the row that keeps the rupee value of one dollar, typed by the Admin
export const USD_INR = '@usd_inr';
// The money of one call, or null when no rate is typed for the model (it is filled in when one is saved).
async function costOf(model: string, input: number, output: number): Promise<number | null> {
  if (!input && !output) return 0;
  const p = (await query<RowDataPacket[]>('SELECT input_per_m, output_per_m FROM ai_prices WHERE model = ?', [model]))[0];
  return p ? (input * Number(p.input_per_m) + output * Number(p.output_per_m)) / 1e6 : null;
}

type Provider = { id: string | null; name: string; base_url: string; model: string | null; key: string };

async function providerFor(id?: string): Promise<Provider> {
  await ensureAiTables();
  const row = (await query<RowDataPacket[]>(id ? 'SELECT * FROM ai_providers WHERE id = ?' : 'SELECT * FROM ai_providers WHERE is_active = 1 LIMIT 1', id ? [id] : []))[0];
  if (row) return { id: row.id, name: row.name, base_url: row.base_url, model: row.model, key: decryptSecret(row.api_key) };
  if (id) throw new Error('That API key is not there any more');
  if (!process.env.OPENAI_API_KEY) throw Object.assign(new Error('No AI api key is set up'), { status: 401 });
  return { id: null, name: 'Server key (.env)', base_url: DEFAULT_BASE_URL, model: null, key: process.env.OPENAI_API_KEY };
}

// The same answer as openai.chat.completions.create. A service added on the settings page is used with its own model name.
export async function aiChat(feature: string, params: any, userEmail?: string | null, providerId?: string): Promise<any> {
  const p = await providerFor(providerId);
  const model = p.model || params.model;
  const client = new OpenAI({ apiKey: p.key, baseURL: p.base_url });
  const record = async (usage: any, error: string | null) => {
    const name = String(model).slice(0, 100), input = Number(usage?.prompt_tokens) || 0, output = Number(usage?.completion_tokens) || 0;
    const cost = await costOf(name, input, output).catch(() => null);
    await execute(
      'INSERT INTO ai_usage (id, created_at, feature, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, ok, error, user_email) VALUES (?,NOW(),?,?,?,?,?,?,?,?,?,?)',
      [uuidv4(), feature, p.name, name, input, output, Number(usage?.total_tokens) || 0, cost, error ? 0 : 1, error, userEmail || null],
    ).catch(e => console.error('[ai] the usage could not be saved:', e?.message || e)); // never stops the work itself
  };
  try {
    const res: any = await client.chat.completions.create({ ...params, model });
    await record(res?.usage, null);
    return res;
  } catch (e: any) {
    // the message of a service can repeat part of the key
    await record(null, String(e?.message || e).split(p.key).join('***').replace(/sk-[A-Za-z0-9_*-]+/g, 'sk-***').slice(0, 300));
    throw e;
  }
}

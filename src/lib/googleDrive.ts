import { google } from 'googleapis';
import { Readable } from 'stream';
import { writeFile, mkdir } from 'fs/promises';
import path from 'path';
import { scopeCompany } from './company-scope';
import { firstCompanyId } from './company';
import { query, execute } from './db';
import { getConfig } from './app-config';
import { RowDataPacket } from 'mysql2';
import { uuidv4 } from './utils';

// Employee documents live in Drive under one folder per employee, named
// "<emp_code> - <full_name>", inside GOOGLE_DRIVE_ROOT_FOLDER_ID.
//
// Two auth methods are supported:
// 1. Service Account (GOOGLE_SERVICE_ACCOUNT_KEY_BASE64) - the target folder
//    (or a Shared Drive) must be shared with the service account's
//    client_email as Editor, since service accounts have no My Drive of
//    their own.
// 2. OAuth2 (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, refresh token) - acts
//    as the Google account that connected via Settings > Google Drive, so
//    the folder just needs to belong to (or be shared with) that account.
//    The refresh token is stored in the google_drive_auth table (not
//    .env.local) so connecting from Settings takes effect immediately, with
//    no server restart - important on hosts where the app process can't
//    rewrite its own .env file or restart itself. GOOGLE_REFRESH_TOKEN in
//    the env is still honored as a fallback for a manually-configured token.

let driveClient: ReturnType<typeof google.drive> | null = null;
const folderCache = new Map<string, string>();

let authTableEnsured = false;
async function ensureAuthTable() {
  if (authTableEnsured) return;
  await execute(`
    CREATE TABLE IF NOT EXISTS google_drive_auth (
      id INT PRIMARY KEY,
      refresh_token TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  authTableEnsured = true;
}

// Short-lived cache, same tradeoff as other lookup caches in this codebase -
// avoids a DB round trip on every single Drive call.
let cachedToken: { value: string | null; expiresAt: number } = { value: null, expiresAt: 0 };

async function getStoredRefreshToken(): Promise<string | null> {
  if (cachedToken.expiresAt > Date.now()) return cachedToken.value;
  await ensureAuthTable();
  const rows = await query<RowDataPacket[]>('SELECT refresh_token FROM google_drive_auth WHERE id = 1');
  const value = rows[0]?.refresh_token || process.env.GOOGLE_REFRESH_TOKEN || null;
  cachedToken = { value, expiresAt: Date.now() + 30_000 };
  return value;
}

export async function saveRefreshToken(token: string): Promise<void> {
  await ensureAuthTable();
  await execute(
    'INSERT INTO google_drive_auth (id, refresh_token) VALUES (1, ?) ON DUPLICATE KEY UPDATE refresh_token = VALUES(refresh_token)',
    [token]
  );
  cachedToken = { value: token, expiresAt: Date.now() + 30_000 };
  driveClient = null; // force re-creation with the new token on next use
  // Cached folder IDs belong to whichever account was connected when they
  // were resolved - reusing them after switching accounts would silently
  // target a folder the new account can't see (or doesn't own).
  folderCache.clear();
}

export function isOAuthClientConfigured(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

// A readable message when Google Drive refuses us (most often the saved sign-in expired), else null.
export function driveErrorMessage(e: any): string | null {
  const m = String(e?.message || e?.response?.data?.error || e || '');
  if (/invalid_grant|invalid_client|unauthorized_client|Token has been expired or revoked/i.test(m)) return 'The Google Drive connection has expired, so documents cannot be saved or opened right now. Please ask HR to reconnect Google Drive (Settings > Google Drive).';
  if (/Drive|googleapis|ECONNRESET|ETIMEDOUT/i.test(m) && /not configured|quota|rate|ECONN|ETIMEDOUT/i.test(m)) return 'Google Drive is not reachable right now. Please try again in a little while.';
  return null;
}

export async function isDriveConfigured(): Promise<boolean> {
  if (!process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID) {
    console.error('[googleDrive] isDriveConfigured: false - GOOGLE_DRIVE_ROOT_FOLDER_ID is not set');
    return false;
  }
  if (process.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64) return true;
  const oauthConfigured = isOAuthClientConfigured();
  const refreshToken = await getStoredRefreshToken();
  if (oauthConfigured && refreshToken) return true;
  console.error(
    `[googleDrive] isDriveConfigured: false - oauthClientConfigured=${oauthConfigured} (GOOGLE_CLIENT_ID=${!!process.env.GOOGLE_CLIENT_ID}, GOOGLE_CLIENT_SECRET=${!!process.env.GOOGLE_CLIENT_SECRET}), hasStoredRefreshToken=${!!refreshToken}, envRefreshTokenFallback=${!!process.env.GOOGLE_REFRESH_TOKEN}`
  );
  return false;
}

function getRedirectUri(): string {
  return process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/auth/google/callback';
}

async function getOAuthClient() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth client credentials are not configured (GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET)');
  }
  const oAuth2Client = new google.auth.OAuth2(clientId, clientSecret, getRedirectUri());
  const refreshToken = await getStoredRefreshToken();
  if (refreshToken) oAuth2Client.setCredentials({ refresh_token: refreshToken });
  return oAuth2Client;
}

export async function getAuthUrl(state: string): Promise<string> {
  const oAuth2Client = await getOAuthClient();
  return oAuth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: ['https://www.googleapis.com/auth/drive'],
    state,
  });
}

export async function exchangeCodeForTokens(code: string) {
  const oAuth2Client = await getOAuthClient();
  const { tokens } = await oAuth2Client.getToken(code);
  return tokens;
}

async function getDrive() {
  if (driveClient) return driveClient;

  if (isOAuthClientConfigured()) {
    const refreshToken = await getStoredRefreshToken();
    if (refreshToken) {
      driveClient = google.drive({ version: 'v3', auth: await getOAuthClient() });
      return driveClient;
    }
  }

  const keyBase64 = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64;
  if (!keyBase64) throw new Error('Google Drive is not authorized yet. Connect an account from Settings > Google Drive, or configure GOOGLE_SERVICE_ACCOUNT_KEY_BASE64.');
  const credentials = JSON.parse(Buffer.from(keyBase64, 'base64').toString('utf8'));
  const auth = new google.auth.GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/drive'] });
  driveClient = google.drive({ version: 'v3', auth });
  return driveClient;
}

function rootFolderId(): string {
  const id = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
  if (!id) throw new Error('GOOGLE_DRIVE_ROOT_FOLDER_ID is not configured');
  return id;
}

// Each company keeps its files in its own folder. The first company keeps working in the Drive root folder itself (so its existing
// folders and links stay exactly where they are); every other company gets a folder under the root, named after the company, made on
// first use and remembered in companies.drive_folder_id. companyId empty = the company of this request.
async function companyRootId(companyId?: string): Promise<string> {
  const root = rootFolderId();
  const cid = companyId || scopeCompany() || (await firstCompanyId());
  if (!cid || cid === (await firstCompanyId())) return root;
  const key = 'company:' + cid;
  const cached = folderCache.get(key);
  if (cached) return cached;
  return once(key, async () => {
    const co = (await query<RowDataPacket[]>('SELECT name, drive_folder_id FROM companies WHERE id = ?', [cid]).catch(() => []))[0];
    if (!co) return root;
    let id: string | null = co.drive_folder_id && (await folderUsable(co.drive_folder_id)) ? co.drive_folder_id : null;
    if (!id) {
      const name = String(co.name).replace(/[\\/:*?"<>|']/g, ' ').replace(/\s+/g, ' ').trim() || 'Company';
      id = (await findFolder(name, root)) || (await createFolder(name, root));
      await execute('UPDATE companies SET drive_folder_id = ? WHERE id = ?', [id, cid]).catch(() => {});
    }
    folderCache.set(key, id);
    return id;
  });
}

async function findFolder(name: string, parentId: string): Promise<string | null> {
  const drive = await getDrive();
  const safeName = name.replace(/'/g, "\\'");
  const res = await drive.files.list({
    q: `name='${safeName}' and mimeType='application/vnd.google-apps.folder' and '${parentId}' in parents and trashed=false`,
    fields: 'files(id,name)',
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  return res.data.files?.[0]?.id || null;
}

async function createFolder(name: string, parentId: string): Promise<string> {
  const drive = await getDrive();
  const res = await drive.files.create({
    requestBody: { name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] },
    fields: 'id',
    supportsAllDrives: true,
  });
  return res.data.id as string;
}

// Calls that need the same folder at the same moment (several files of one employee sent together, or two requests at once) share
// one lookup. Without this each of them looked, found nothing, and made its own folder.
const folderInFlight = new Map<string, Promise<string>>();
function once(key: string, make: () => Promise<string>): Promise<string> {
  let p = folderInFlight.get(key);
  if (!p) { p = make().finally(() => folderInFlight.delete(key)); folderInFlight.set(key, p); }
  return p;
}

async function folderUsable(id: string): Promise<boolean> {
  try {
    const drive = await getDrive();
    const r = await drive.files.get({ fileId: id, fields: 'id,trashed,mimeType', supportsAllDrives: true });
    return !r.data.trashed && r.data.mimeType === 'application/vnd.google-apps.folder';
  } catch { return false; }
}

// An employee's folder is found by the employee code at the start of its name, so a change of the employee's name (or another
// copy of the server) does not start a second folder. When there are several, the oldest is used.
async function findEmployeeFolder(empCode: string, parentId: string): Promise<string | null> {
  const drive = await getDrive();
  const safe = empCode.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const res = await drive.files.list({
    q: `name contains '${safe}' and mimeType='application/vnd.google-apps.folder' and '${parentId}' in parents and trashed=false`,
    fields: 'files(id,name,createdTime)',
    orderBy: 'createdTime',
    pageSize: 100,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  const hit = (res.data.files || []).find(f => f.name === empCode || (f.name || '').startsWith(empCode + ' - '));
  return hit?.id || null;
}

export async function getEmployeeFolderId(empCode: string, employeeName?: string): Promise<string> {
  const cached = folderCache.get(empCode);
  if (cached) return cached;
  return once('emp:' + empCode, async () => {
    // the folder remembered in the database comes first: it survives restarts and several running copies of the server
    const emp = (await query<RowDataPacket[]>('SELECT drive_folder_id, company_id FROM employees WHERE emp_code = ? LIMIT 1', [empCode]).catch(() => []))[0];
    const saved = emp?.drive_folder_id as string | undefined;
    let folderId: string | null = saved && (await folderUsable(saved)) ? saved : null;
    if (!folderId) {
      const parentId = await companyRootId(emp?.company_id);
      folderId = await findEmployeeFolder(empCode, parentId);
      if (!folderId) folderId = await createFolder(employeeName ? `${empCode} - ${employeeName}` : empCode, parentId);
      await execute('UPDATE employees SET drive_folder_id = ? WHERE emp_code = ?', [folderId, empCode]).catch(() => {});
    }
    folderCache.set(empCode, folderId);
    return folderId;
  });
}

// A folder by name directly under the Drive root folder (made on first use), for files that do not belong to one employee.
export async function getNamedFolderId(name: string): Promise<string> {
  const parentId = await companyRootId();
  const key = 'named:' + parentId + ':' + name;
  const cached = folderCache.get(key);
  if (cached) return cached;
  return once(key, async () => {
    let folderId = await findFolder(name, parentId);
    if (!folderId) folderId = await createFolder(name, parentId);
    folderCache.set(key, folderId);
    return folderId;
  });
}

// Saves a file on Google Drive (never on the server's disk) and returns "drive:<file id>", the value kept in the database.
export async function saveToDriveFolder(folderName: string, fileName: string, buf: Buffer, mimeType: string): Promise<string> {
  if (!(await isDriveConfigured())) throw new Error('Google Drive is not connected, so the file cannot be saved. Please ask HR to connect Google Drive (Settings > Google Drive).');
  const folderId = await getNamedFolderId(folderName);
  return 'drive:' + await uploadFileToDrive(folderId, fileName, buf, mimeType);
}

export async function uploadFileToDrive(folderId: string, fileName: string, buffer: Buffer, mimeType: string): Promise<string> {
  const drive = await getDrive();
  const res = await drive.files.create({
    requestBody: { name: fileName, parents: [folderId] },
    media: { mimeType: mimeType || 'application/octet-stream', body: Readable.from(buffer) },
    fields: 'id',
    supportsAllDrives: true,
  });
  return res.data.id as string;
}

// Saves a file in a folder, replacing the file of the same name if one is already there (so saving a payslip again does not
// leave two copies).
export async function upsertFileInFolder(folderId: string, fileName: string, buffer: Buffer, mimeType: string): Promise<string> {
  const drive = await getDrive();
  const safe = fileName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const res = await drive.files.list({
    q: `name='${safe}' and '${folderId}' in parents and trashed=false`,
    fields: 'files(id)', pageSize: 1, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const existing = res.data.files?.[0]?.id;
  if (!existing) return uploadFileToDrive(folderId, fileName, buffer, mimeType);
  await drive.files.update({ fileId: existing, media: { mimeType, body: Readable.from(buffer) }, supportsAllDrives: true });
  return existing;
}

export async function downloadFileFromDrive(fileId: string): Promise<Buffer> {
  const drive = await getDrive();
  const res = await drive.files.get(
    { fileId, alt: 'media', supportsAllDrives: true },
    { responseType: 'arraybuffer' }
  );
  return Buffer.from(res.data as ArrayBuffer);
}

export async function getDriveFileMeta(fileId: string): Promise<{ name: string; mimeType: string }> {
  const drive = await getDrive();
  const res = await drive.files.get({ fileId, fields: 'name, mimeType', supportsAllDrives: true });
  return { name: res.data.name as string, mimeType: res.data.mimeType as string };
}

export async function deleteFileFromDrive(fileId: string): Promise<void> {
  const drive = await getDrive();
  await drive.files.delete({ fileId, supportsAllDrives: true }).catch(() => {});
}

// Folder/file names must survive both the local filesystem and Drive's
// naming rules - strip characters that are illegal in a Windows/local path
// (rather than truncating at them, the way path.basename would) instead of
// rejecting or mangling legitimate names that happen to contain them.
export function sanitizeEmployeeFolderName(empCode: string, fullName: string): string {
  return `${empCode} - ${fullName}`.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
}

function employeeUploadDir(empCode: string, fullName: string): { dir: string; folderName: string } {
  const folderName = sanitizeEmployeeFolderName(empCode, fullName);
  return { dir: path.join(process.cwd(), 'public', 'uploads', 'documents', folderName), folderName };
}

// Single entry point for "save this uploaded document somewhere durable" -
// Drive when configured, otherwise a per-employee local folder. Centralizing
// this (previously copy-pasted per route) means a future storage backend, or
// a fix to the save path itself, only needs to change in one place.
// What may be uploaded as an employee document: PDFs, pictures and office files. Web pages, scripts, SVG and programs are refused, because a
// file saved in the public uploads folder is served from this site's own address and a web page there could run in someone's browser.
const ALLOWED_UPLOAD_EXT = new Set(['pdf', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'rtf', 'odt', 'ods']);
export async function assertUploadAllowed(file: File): Promise<void> {
  const reject = (m: string) => { const e: any = new Error(m); e.httpStatus = 422; throw e; };
  const ext = (String(file.name || '').split('.').pop() || '').toLowerCase();
  if (!ALLOWED_UPLOAD_EXT.has(ext)) reject('This file type is not allowed. Upload a PDF, a picture (JPG, PNG) or an Office document.');
  if (/html|javascript|svg|xml|x-msdownload|x-sh/i.test(String(file.type || ''))) reject('This file type is not allowed. Upload a PDF, a picture (JPG, PNG) or an Office document.');
  const cfg = await getConfig();
  const maxMb = Math.max(cfg.upload_one_file_mb, cfg.register_pdf_mb, cfg.register_doc_mb);
  if (file.size > maxMb * 1024 * 1024) reject(`The file is larger than ${maxMb} MB.`);
  if (file.size === 0) reject('The file is empty.');
}

export async function saveEmployeeDocument(empCode: string, fullName: string, file: File): Promise<string> {
  await assertUploadAllowed(file);
  const buf = Buffer.from(await file.arrayBuffer());
  if (await isDriveConfigured()) {
    const folderId = await getEmployeeFolderId(empCode, fullName);
    const driveFileId = await uploadFileToDrive(folderId, file.name, buf, file.type);
    return `drive:${driveFileId}`;
  }
  const { dir, folderName } = employeeUploadDir(empCode, fullName);
  await mkdir(dir, { recursive: true });
  const ext = path.extname(file.name) || '';
  const fileName = `${uuidv4()}${ext}`;
  await writeFile(path.join(dir, fileName), buf);
  return `uploads/documents/${folderName}/${fileName}`;
}

// ---- tidying up folders that were made twice for one employee (the older bug) ----
export interface DriveFolderInfo { id: string; name: string; createdTime: string; files: number }
export interface DuplicateFolderGroup { key: string; folders: DriveFolderInfo[] }

async function listRootFolders(): Promise<{ id: string; name: string; createdTime: string }[]> {
  const drive = await getDrive();
  const out: { id: string; name: string; createdTime: string }[] = [];
  let pageToken: string | undefined;
  do {
    const res: any = await drive.files.list({
      q: `mimeType='application/vnd.google-apps.folder' and '${await companyRootId()}' in parents and trashed=false`,
      fields: 'nextPageToken,files(id,name,createdTime)', pageSize: 1000, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true,
    });
    out.push(...(res.data.files || []));
    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);
  return out;
}

async function listChildren(folderId: string): Promise<{ id: string }[]> {
  const drive = await getDrive();
  const out: { id: string }[] = [];
  let pageToken: string | undefined;
  do {
    const res: any = await drive.files.list({
      q: `'${folderId}' in parents and trashed=false`, fields: 'nextPageToken,files(id)', pageSize: 1000, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true,
    });
    out.push(...(res.data.files || []));
    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);
  return out;
}

// Folders under the Drive root that share the same employee code (the part of the name before " - ").
export async function findDuplicateFolders(): Promise<DuplicateFolderGroup[]> {
  const groups = new Map<string, { id: string; name: string; createdTime: string }[]>();
  for (const f of await listRootFolders()) {
    const key = String(f.name || '').split(' - ')[0].trim();
    if (!key) continue;
    groups.set(key, [...(groups.get(key) || []), f]);
  }
  const result: DuplicateFolderGroup[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    list.sort((a, b) => String(a.createdTime).localeCompare(String(b.createdTime)));
    const folders: DriveFolderInfo[] = [];
    for (const f of list) folders.push({ ...f, files: (await listChildren(f.id)).length });
    result.push({ key, folders });
  }
  return result.sort((a, b) => a.key.localeCompare(b.key));
}

// Moves everything from the extra folders into one folder per employee and puts the emptied folders in the Drive trash (they can
// be restored from there). With a key only that employee code is tidied. The folder kept is the one saved on the employee, else the oldest. Files are referred to by their Drive
// id, so moving them does not break any link in the portal.
export async function mergeDuplicateFolders(onlyKey?: string): Promise<{ groups: number; filesMoved: number; foldersTrashed: number }> {
  const drive = await getDrive();
  let groupsDone = 0, filesMoved = 0, foldersTrashed = 0;
  for (const g of await findDuplicateFolders()) {
    if (onlyKey && g.key !== onlyKey) continue;
    const saved = (await query<RowDataPacket[]>('SELECT drive_folder_id FROM employees WHERE emp_code = ? LIMIT 1', [g.key]).catch(() => []))[0]?.drive_folder_id as string | undefined;
    const keep = g.folders.find(f => f.id === saved) || g.folders[0];
    for (const extra of g.folders) {
      if (extra.id === keep.id) continue;
      let moved = 0;
      for (const child of await listChildren(extra.id)) {
        await drive.files.update({ fileId: child.id, addParents: keep.id, removeParents: extra.id, fields: 'id', supportsAllDrives: true });
        moved++;
      }
      // the folder is trashed only when nothing is left in it
      if ((await listChildren(extra.id)).length === 0) {
        await drive.files.update({ fileId: extra.id, requestBody: { trashed: true }, fields: 'id', supportsAllDrives: true });
        foldersTrashed++;
      }
      filesMoved += moved;
    }
    await execute('UPDATE employees SET drive_folder_id = ? WHERE emp_code = ?', [keep.id, g.key]).catch(() => {});
    folderCache.delete(g.key);
    groupsDone++;
  }
  return { groups: groupsDone, filesMoved, foldersTrashed };
}

export async function testDriveConnection(): Promise<{ folderId: string; folderName: string }> {
  const drive = await getDrive();
  const folderId = rootFolderId();

  const res = await drive.files.get({
    fileId: folderId,
    fields: 'id, name, mimeType, trashed',
    supportsAllDrives: true,
  });

  if (res.data.trashed) throw new Error('The configured Drive folder has been moved to trash.');
  if (res.data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('GOOGLE_DRIVE_ROOT_FOLDER_ID does not point to a folder.');
  }

  return { folderId: res.data.id as string, folderName: res.data.name as string };
}

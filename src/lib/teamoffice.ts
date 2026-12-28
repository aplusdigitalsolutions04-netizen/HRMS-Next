import { foreignEmpCodes } from './attendance-company';
import { query, execute } from './db';
import { calcHours, uuidv4 } from './utils';
import { isHoliday } from './holidays';
import { attendanceByBehavior, matchSourceCode, getStatuses } from './status-master';
import { RowDataPacket } from 'mysql2';
import { getHourRules, dayKindByHours } from './attendance-rules';

async function getTeamOfficeSettings(): Promise<Record<string, string>> {
  const rows = await query<RowDataPacket[]>(
    "SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('teamoffice_api_url','teamoffice_corp_id','teamoffice_username','teamoffice_password')"
  );
  const settings: Record<string, string> = {};
  for (const r of rows) settings[r.setting_key] = r.setting_value;
  return settings;
}

export async function getTeamOfficeApiUrl(): Promise<string> {
  const settings = await getTeamOfficeSettings();
  let apiUrl = settings.teamoffice_api_url?.trim() || process.env.TEAMOFFICE_API_URL?.trim();
  if (!apiUrl) apiUrl = 'https://api.etimeoffice.com/api';
  if (apiUrl.endsWith('/')) apiUrl = apiUrl.slice(0, -1);
  return apiUrl;
}

export async function getTeamOfficeApiKey(): Promise<string | undefined> {
  const settings = await getTeamOfficeSettings();
  let apiKey = process.env.TEAMOFFICE_API_KEY?.trim();
  const corpId = settings.teamoffice_corp_id?.trim() || process.env.TEAMOFFICE_CORP_ID?.trim();
  const username = settings.teamoffice_username?.trim() || process.env.TEAMOFFICE_USERNAME?.trim();
  const password = settings.teamoffice_password?.trim() || process.env.TEAMOFFICE_PASSWORD?.trim();
  if (corpId && username && password) {
    apiKey = Buffer.from(`${corpId}:${username}:${password}:True`).toString('base64');
  }
  return apiKey;
}

const pad = (n: number) => String(n).padStart(2, '0');
const parsePunchTime = (raw: any) => {
  const s = String(raw || '').trim();
  return /^\d{1,2}:\d{2}/.test(s) ? s : '';
};

// Half-day threshold (hours) from Attendance Settings; default 4.
// Company weekly-off days (0 = Sunday ... 6 = Saturday), set in Settings > Attendance Settings.
// Saturday and Sunday unless HR changes it; an empty value means no fixed weekly off.
export async function getWeeklyOffDays(): Promise<number[]> {
  const rows = await query<RowDataPacket[]>("SELECT setting_value FROM system_settings WHERE setting_key = 'attendance_weekly_off_days'");
  if (rows.length === 0 || rows[0].setting_value === null) return [0, 6];
  return String(rows[0].setting_value).split(',').map(x => parseInt(x.trim())).filter(n => n >= 0 && n <= 6);
}

// Hours needed for a Half day (Attendance Settings > Half day hours). Below this a day gives no attendance; from the Full day hours up it is a full day.
export async function getHalfDayThreshold(): Promise<number> {
  return (await getHourRules()).half;
}

// The status code to save for a day, decided from the Status Master (Settings > Status
// Master) and the day's punches. Used by both the monthly import and the live sync so
// they always agree.
//
//   raw status from TeamOffice -> mapped through each status's "TeamOffice codes"
//   punched on a week off / holiday          -> the Extra Work status
//   holiday (Holiday Calendar) and nobody in -> the Holiday status, not an absence
//   Present with both punches: Full day hours or more -> Present, Half day hours or more -> Half Day, less -> Absent (Attendance Settings)
//   no usable raw status                     -> Present if both punches exist, else Absent
//
// live = true is for a day still in progress: an IN punch alone is already Present
// (TeamOffice reports such a day as absent until the OUT punch arrives).
export async function resolveAttendanceStatus(o: {
  rawStatus?: string; inTime: string; outTime: string; hours: number; threshold: number;
  isHoliday: boolean; existingStatus?: string; live?: boolean;
  date?: string; // YYYY-MM-DD, lets the company weekly-off days apply
}): Promise<{ status: string; recognized: boolean }> {
  const code = async (behavior: string, fallback: string) => (await attendanceByBehavior(behavior))?.code || fallback;
  const raw = (o.rawStatus || '').trim();
  const row = raw ? await matchSourceCode(raw) : undefined;
  const existing = o.existingStatus ? (await getStatuses('attendance', true)).find(r => r.code === o.existingStatus) : undefined;
  const punched = !!o.inTime;
  const complete = !!(o.inTime && o.outTime);

  let behavior = row?.behavior || '';
  let recognized = !raw || !!row;
  if (!raw || !row) behavior = (o.live ? punched : complete) ? 'present' : 'absent'; // nothing usable from TeamOffice
  if (o.live && behavior === 'absent' && punched) behavior = 'present';

  // The company's weekly-off days decide this - not each person's own TeamOffice roster - so a
  // Saturday can no longer be Absent for one employee and Week Off for another. Nobody in: Week Off.
  // Somebody came in: Extra Work.
  let weeklyOff = false;
  if (o.date && /^\d{4}-\d{2}-\d{2}$/.test(o.date)) weeklyOff = (await getWeeklyOffDays()).includes(new Date(o.date + 'T00:00:00Z').getUTCDay());

  // Week offs and holidays come only from Settings (Attendance Settings > Weekly off days, Holiday Settings). A "week off" or
  // "holiday" code from one person's TeamOffice roster does not make a normal working day an off day: that day follows the punches.
  const knownDate = !!(o.date && /^\d{4}-\d{2}-\d{2}$/.test(o.date));
  if (knownDate && !weeklyOff && !o.isHoliday && (behavior === 'week_off' || behavior === 'holiday')) {
    behavior = (o.live ? punched : complete) ? 'present' : 'absent';
  }
  const offDay = weeklyOff || o.isHoliday
    || (!knownDate && (behavior === 'week_off' || behavior === 'holiday' || existing?.behavior === 'week_off' || existing?.behavior === 'extra_work'));
  if (offDay && punched) return { status: await code('extra_work', 'EW'), recognized };
  // Came in but never punched out (a day that is over): a Half Day, until the person applies for a correction and HR approves it
  if (!o.live && punched && !complete && !weeklyOff && !o.isHoliday) return { status: await code('half_day', 'HD'), recognized };
  if (weeklyOff && !o.isHoliday) return { status: await code('week_off', 'WO'), recognized };
  if (o.isHoliday && behavior === 'absent') return { status: await code('holiday', 'HOL'), recognized };
  if (behavior === 'present') {
    if (complete && o.hours > 0) {
      const kind = dayKindByHours(o.hours, await getHourRules());
      if (kind === 'none') return { status: await code('absent', 'A'), recognized };
      return { status: await code(kind === 'half' ? 'half_day' : 'present', kind === 'half' ? 'HD' : 'P'), recognized };
    }
    return { status: await code('present', 'P'), recognized };
  }
  if (row && behavior === row.behavior) return { status: row.code, recognized };
  return { status: await code(behavior, behavior === 'absent' ? 'A' : 'P'), recognized };
}

// Pulls IN/OUT punches for one day (today by default) from TeamOffice ('ALL' or one
// emp code) and saves them: check-in time, check-out time, hours and status. Anyone
// with an IN punch is counted in right away, even before their OUT punch exists, and
// the OUT time is filled in the next time this runs. People with no punch are left
// alone (not marked absent mid-day). HR's manual entries are never overwritten.
// Two syncs running at the same moment (the background timer, a page poll, a hot reload) would both find "no row yet"
// and both insert it, so the same day appeared many times. Runs are therefore queued: one at a time, process-wide.
const gl = globalThis as any;
export function syncTodayPunches(empCode: string, createdBy: string, date: Date = new Date()): Promise<{ synced: boolean; count: number; reason?: string }> {
  const run = () => syncTodayPunchesNow(empCode, createdBy, date);
  const next = (gl.__punchSyncChain || Promise.resolve()).then(run, run);
  gl.__punchSyncChain = next.catch(() => undefined);
  return next;
}

async function syncTodayPunchesNow(empCode: string, createdBy: string, date: Date): Promise<{ synced: boolean; count: number; reason?: string }> {
  const apiKey = await getTeamOfficeApiKey();
  if (!apiKey) return { synced: false, count: 0, reason: 'TeamOffice not configured' };
  const apiUrl = await getTeamOfficeApiUrl();

  const d = date;
  const dmy = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const day = d.toLocaleDateString('en-US', { weekday: 'long' });

  const res = await fetch(`${apiUrl}/DownloadInOutPunchData?Empcode=${encodeURIComponent(empCode)}&FromDate=${dmy}&ToDate=${dmy}`, {
    headers: { 'Content-Type': 'application/json', Authorization: `Basic ${apiKey}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) return { synced: false, count: 0, reason: `TeamOffice returned ${res.status}` };
  const data = await res.json();
  if (data.Error) return { synced: false, count: 0, reason: data.Msg || 'TeamOffice error' };

  const threshold = await getHalfDayThreshold();
  const todayIsHoliday = await isHoliday(dateStr);
  let count = 0;
  const foreign = await foreignEmpCodes();
  for (const rec of data.InOutPunchData || []) {
    const code = String(rec.Empcode || '');
    const inTime = parsePunchTime(rec.INTime);
    if (!code || !inTime || foreign.has(code)) continue;
    const outTime = parsePunchTime(rec.OUTTime);
    const hours = parseFloat(calcHours(inTime, outTime)) || 0;

    const existing = await query<RowDataPacket[]>('/*all-companies*/ SELECT id, status, remark FROM attendance WHERE emp_code = ? AND attendance_date = ?', [code, dateStr]);
    // Manual entries (e.g. Work From Home) are never overwritten by a sync.
    if (existing[0]?.remark?.startsWith('Manual entry')) continue;
    const { status } = await resolveAttendanceStatus({
      rawStatus: String(rec.Status || ''), inTime, outTime, hours, threshold,
      isHoliday: todayIsHoliday, existingStatus: existing[0]?.status, live: true, date: dateStr,
    });
    if (existing.length > 0) {
      await execute(
        '/*all-companies*/ UPDATE attendance SET in_time=?, out_time=?, working_hours=?, status=?, remark=?, is_status=1 WHERE id=?',
        [inTime, outTime || null, hours, status, 'Imported from TeamOffice', existing[0].id]
      );
    } else {
      try {
        await execute(
          'INSERT INTO attendance (id, emp_code, name, department, attendance_date, day, in_time, out_time, working_hours, status, remark, created_by, is_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)',
          [uuidv4(), code, rec.Name || null, null, dateStr, day, inTime, outTime || null, hours, status, 'Imported from TeamOffice', createdBy]
        );
      } catch (e: any) {
        if (e?.errno === 1452) continue; // this code has no employee record, and the database does not accept it
        throw e;
      }
    }
    count++;
  }
  return { synced: count > 0, count, reason: count > 0 ? undefined : 'No punch yet' };
}

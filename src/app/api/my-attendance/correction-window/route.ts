// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess } from '@/lib/utils';
import { correctionWindow, getHourRules, getCorrectionCutoffTime, monthCloseAt } from '@/lib/attendance-rules';

const p2 = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;

// ?month=YYYY-MM -> can the signed-in employee still raise correction requests for that month, and until when.
// Also returns the hour rules (Full / Half day) so the Monthly Records page can show them.
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const ym = new URL(req.url).searchParams.get('month') || '';
    const rules = await getHourRules();
    const base = { full_day_hours: rules.full, half_day_hours: rules.half, cutoff_time: await getCorrectionCutoffTime() };
    if (!/^\d{4}-\d{2}$/.test(ym)) return jsonSuccess(base);
    const w = await correctionWindow(ym + '-01', user.emp_code || '');
    return jsonSuccess({ ...base, month: ym, open: w.open, unlocked: w.unlocked, closes_at: local(w.open ? w.closesAt : await monthCloseAt(ym)), until: w.unlocked ? local(w.closesAt) : null, message: w.message });
  } catch (e: any) { return jsonError(e, 500); }
}
export const GET = withApiLog(GET_handler);

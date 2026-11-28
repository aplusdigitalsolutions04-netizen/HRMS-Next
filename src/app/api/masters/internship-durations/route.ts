// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { internshipDurations, saveInternshipDurations } from '@/lib/letters';
import { auditFrom } from '@/lib/audit';

// Masters > Internship Durations: the lengths (1 Month, 3 Months ...) an internship letter can name.
// GET -> { durations: string[] }; PUT { durations: string[] } saves the whole list.
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return jsonError('Insufficient permissions', 403);
    return jsonSuccess({ durations: await internshipDurations() });
  } catch (e: any) { return jsonError(e, 500); }
}

async function PUT_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin' || !checkPermission(user, 'edit_employee')) return jsonError('Insufficient permissions', 403);
    const b = await req.json();
    const durations = await saveInternshipDurations(b.durations);
    await auditFrom(user, 'internship_durations_changed', 'settings', 'internship_durations', { count: durations.length });
    return jsonSuccess({ durations, message: 'Saved' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);
export const PUT = withApiLog(PUT_handler);

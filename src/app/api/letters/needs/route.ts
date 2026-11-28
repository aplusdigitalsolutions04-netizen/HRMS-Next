// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission } from '@/lib/utils';
import { letterNeeds, ensureLetterTemplates } from '@/lib/letters';

// What the chosen letter needs before it can be made (Make a letter, step 1). POST { employee_id, letter_type, fields? }
// -> { needs: [{ key, label, type: 'date' | 'text', value, from: 'profile' | 'asked' | 'missing', required, options? }] }
// The words the text of the letter uses are filled from what is on record (the profile, the company settings); the ones that are empty
// are listed as required, so the person making the letter fills them before the letter is prepared.
async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin' || !checkPermission(user, 'edit_employee')) return jsonError('Insufficient permissions', 403);
    const b = await req.json();
    await ensureLetterTemplates();
    const needs = await letterNeeds(String(b.employee_id || ''), String(b.letter_type || ''), b.fields || {});
    if (!needs) return jsonError('Employee or letter not found', 404);
    return jsonSuccess({ needs });
  } catch (e: any) { return jsonError(e, 500); }
}

export const POST = withApiLog(POST_handler);

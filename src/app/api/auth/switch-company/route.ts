// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess } from '@/lib/utils';
import { decodeToken, createToken, applySessionConfig } from '@/lib/auth';
import { companiesFor } from '@/lib/company';

// Needs a valid sign-in. Checks the person may use the company asked for (the Admin and logins with all-companies access may use any
// active company; others only those given to them; an employee only their own) and gives the same sign-in again, now for that company.
async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    const b = await req.json().catch(() => ({}));
    const companyId = String(b.company_id || '').trim();
    if (!companyId) return jsonError('Please choose a company', 400);
    const co = (await companiesFor(user)).find(c => c.id === companyId);
    if (!co) return jsonError('You do not have access to this company, or it is not active', 403);
    const old = decodeToken(String(req.headers.get('authorization') || '').slice(7));
    if (!old) return jsonError('Not authenticated', 401);
    await applySessionConfig();
    const { iat, exp, ...rest } = old;
    const access_token = createToken({ ...rest, cid: co.id });
    return jsonSuccess({ access_token, company_id: co.id, company_name: co.name });
  } catch (e: any) { return jsonError(e, 500); }
}
export const POST = withApiLog(POST_handler);

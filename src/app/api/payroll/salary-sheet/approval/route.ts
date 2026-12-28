// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, createNotification } from '@/lib/utils';
import { getSheetApproval, sendSheetToAdmin, decideSheet } from '@/lib/salary-sheet-approval';
import { auditFrom } from '@/lib/audit';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// GET ?month=&year=  where the month's Salary Sheet stands (with HR / with the Admin / approved / sent back)
async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user || user.type !== 'admin') return jsonError('Not authenticated', 401);
    if (!checkPermission(user, 'view_payroll')) return jsonError('Insufficient permissions', 403);
    const sp = new URL(req.url).searchParams;
    const month = parseInt(sp.get('month') || ''), year = parseInt(sp.get('year') || '');
    if (!(month >= 1 && month <= 12) || !year) return jsonError('Pick a month and a year', 422);
    const a = await getSheetApproval(month, year);
    return jsonSuccess({ ...a, can_send: checkPermission(user, 'generate_payslips') && a.status !== 'SENT', can_decide: user.role === 'ADMIN' && a.status === 'SENT' });
  } catch (e: any) { return jsonError(e, 500); }
}

// POST { month, year, action: 'send' | 'approve' | 'reject', note }
//   send     HR gives the sheet to the Admin
//   approve / reject   only the Admin; the sheet then goes back to HR (HR is told in the portal)
async function POST_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user || user.type !== 'admin') return jsonError('Not authenticated', 401);
    const b = await req.json();
    const month = parseInt(b.month), year = parseInt(b.year), action = String(b.action || ''), note = String(b.note || '').trim().slice(0, 500);
    if (!(month >= 1 && month <= 12) || !year) return jsonError('Pick a month and a year', 422);
    const label = `${MONTHS[month - 1]} ${year}`;
    const who = user.email || String(user.id);
    if (action === 'send') {
      if (!checkPermission(user, 'generate_payslips')) return jsonError('Insufficient permissions', 403);
      await sendSheetToAdmin(month, year, who, note);
      await createNotification(`Salary Sheet for approval: ${label}`, `${who} sent the Salary Sheet of ${label} to the Admin for approval.${note ? ' Note: ' + note : ''}`, 'salary_sheet', `${year}-${month}`, true, null);
      await auditFrom(user, 'salary_sheet_sent', 'salary', `${month}/${year}`, { month, year });
      return jsonSuccess({ message: 'Sent to the Admin for approval' });
    }
    if (action === 'approve' || action === 'reject') {
      if (user.role !== 'ADMIN') return jsonError('Only the Admin can approve the Salary Sheet', 403);
      if (action === 'reject' && !note) return jsonError('Write what needs to be changed', 422);
      await decideSheet(month, year, action === 'approve', who, note);
      await createNotification(`Salary Sheet ${action === 'approve' ? 'approved' : 'sent back'}: ${label}`, `The Admin ${action === 'approve' ? 'approved' : 'sent back'} the Salary Sheet of ${label}. It is with HR again.${note ? ' Note: ' + note : ''}`, 'salary_sheet', `${year}-${month}`, true, null);
      await auditFrom(user, action === 'approve' ? 'salary_sheet_approved' : 'salary_sheet_rejected', 'salary', `${month}/${year}`, { month, year, note });
      return jsonSuccess({ message: action === 'approve' ? 'Approved. The sheet is back with HR.' : 'Sent back to HR' });
    }
    return jsonError('Unknown action', 422);
  } catch (e: any) { return jsonError(e?.message ? String(e.message) : e, e?.message && /already|not waiting/.test(e.message) ? 409 : 500); }
}

export const GET = withApiLog(GET_handler);
export const POST = withApiLog(POST_handler);

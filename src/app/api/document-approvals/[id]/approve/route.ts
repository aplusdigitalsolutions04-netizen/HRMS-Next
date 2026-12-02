// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, now, checkPermission } from '@/lib/utils';
import { query, execute } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { DOC_OPTIONS } from '@/lib/documents';
import { deleteFileFromDrive } from '@/lib/googleDrive';

async function POST_handler(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin') return new Response(JSON.stringify({ detail: 'Insufficient permissions' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    if (!checkPermission(user, 'approve_documents')) return jsonError('Insufficient permissions', 403);
    const { id } = await params;
    const doc = (await query<RowDataPacket[]>('SELECT employee_id, document_type, temp_file_path FROM document_approvals WHERE id=?', [id]))[0];
    if (!doc) return jsonError('Document not found', 404);
    await execute('UPDATE document_approvals SET action=?, reviewed_by=?, reviewed_at=? WHERE id=?', ['approved', user.email, now(), id]);
    // the approved file becomes the one on the employee's profile, so HR's employee page shows the latest document and not the old one
    try {
      if (doc.document_type === 'Additional') {
        const cur = (await query<RowDataPacket[]>('SELECT additional_documents FROM employees WHERE id=?', [doc.employee_id]))[0];
        let list: string[] = [];
        try { const v = JSON.parse(cur?.additional_documents || '[]'); if (Array.isArray(v)) list = v; } catch { list = []; }
        if (!list.includes(doc.temp_file_path)) list.push(doc.temp_file_path);
        await execute('UPDATE employees SET additional_documents=? WHERE id=?', [JSON.stringify(list), doc.employee_id]);
      } else {
        const opt = DOC_OPTIONS.find(o => o.key === doc.document_type);
        if (opt) {
          const old = (await query<RowDataPacket[]>(`SELECT \`${opt.column}\` AS v FROM employees WHERE id=?`, [doc.employee_id]))[0]?.v;
          await execute(`UPDATE employees SET \`${opt.column}\`=? WHERE id=?`, [doc.temp_file_path, doc.employee_id]);
          if (old && old !== doc.temp_file_path && String(old).startsWith('drive:')) { try { await deleteFileFromDrive(String(old).slice(6)); } catch { /* the old copy stays in Drive */ } }
        }
      }
    } catch (err) { console.error('[document-approvals/approve] could not update the employee record:', (err as any)?.message || err); }
    return jsonSuccess({ message: 'Document approved' });
  } catch (e: any) { return jsonError(e, 500); }
}

export const POST = withApiLog(POST_handler);

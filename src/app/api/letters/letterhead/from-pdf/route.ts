// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, jsonSuccess, checkPermission, uuidv4 } from '@/lib/utils';
import { detectLetterheadMm } from '@/lib/letterhead-detect';
import { writeFile, mkdir, readFile, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { execFile } from 'child_process';

// A letterhead uploaded as a PDF: page 1 is drawn as a picture (the letters are made with pdfkit, which places pictures), and the
// empty space at the top and bottom is measured so HR does not have to type it. Nothing is saved here; the Letterhead page gets the
// picture back and saves it with the usual Save button, so the PDF is only needed once.
// POST { pdf: "data:application/pdf;base64,..." } -> { image: "data:image/png;base64,...", top_mm, bottom_mm }
const PDF = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/;
const MAX_PDF = 6 * 1024 * 1024;

async function POST_handler(req: NextRequest) {
  const dir = join(tmpdir(), `lh-pdf-${uuidv4()}`);
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin' || !checkPermission(user, 'edit_employee')) return jsonError('Insufficient permissions', 403);
    const b = await req.json().catch(() => ({}));
    const m = typeof b.pdf === 'string' ? PDF.exec(b.pdf) : null;
    if (!m) return jsonError('Choose a PDF file', 422);
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > MAX_PDF) return jsonError('The PDF is too big. Keep it under 6 MB.', 422);
    if (buf.subarray(0, 5).toString() !== '%PDF-') return jsonError('This file is not a PDF', 422);

    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'input.pdf'), buf);
    // pdf.js cannot run inside the bundled server chunks, so the page is drawn by a plain Node script (see scripts/pdf-first-page.mjs)
    await new Promise<void>((resolve) => execFile(process.execPath, [join(process.cwd(), 'scripts', 'pdf-first-page.mjs'), join(dir, 'input.pdf'), dir], { maxBuffer: 1024 * 1024 * 50, timeout: 60000 }, () => resolve()));
    let result: any = {};
    try { result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')); } catch { /* no result */ }
    if (!result.ok) return jsonError('Could not read this PDF. Save the letterhead as a PNG or JPG picture and upload that instead.', 422);

    const sharp = (await import('sharp')).default;
    let png = await readFile(join(dir, 'page.png'));
    let image = '';
    if (png.length <= 3 * 1024 * 1024) image = 'data:image/png;base64,' + png.toString('base64');
    else { // a big page picture: a high quality JPG keeps the saved setting small
      const jpg = await sharp(png).flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
      if (jpg.length > 3 * 1024 * 1024) return jsonError('This letterhead is too heavy. Save it with a smaller picture size and try again.', 422);
      image = 'data:image/jpeg;base64,' + jpg.toString('base64'); png = jpg;
    }
    const mm = await detectLetterheadMm(png);
    return jsonSuccess({ image, top_mm: mm ? mm.top_mm : null, bottom_mm: mm ? mm.bottom_mm : null });
  } catch (e: any) { return jsonError(e, 500); }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

export const POST = withApiLog(POST_handler);

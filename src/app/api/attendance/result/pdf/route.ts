// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest } from 'next/server';
import { getAuthUser, jsonError, hasAnyPermission } from '@/lib/utils';
import { query } from '@/lib/db';
import { RowDataPacket } from 'mysql2';
import { deptSqlFor } from '@/lib/emp-dept';
import { employeeCodesWithout } from '@/lib/status-master';
import { monthFigures, emptyFigures } from '@/lib/attendance-month';
import { cleanRemark, changesForMonth } from '@/lib/attendance-changes';

// The Attendance Summary of one month as a PDF. GET ?month=&year=[&search=][&department=]
// a file name from parts: Name_Attendance_December-2026_0027 (only letters, numbers, dot and dash are kept)
const pdfName = (parts: any[]) => parts.map(p => String(p || '').trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9.-]/g, '')).filter(Boolean).join('_');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const latin = (v: any) => String(v ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x09\x0a\x20-\x7e\xa0-\xff]/g, '');
const n1 = (v: any) => (Number.isInteger(Number(v)) ? String(Number(v)) : Number(v).toFixed(1));

async function GET_handler(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return jsonError('Not authenticated', 401);
    if (user.type !== 'admin' || !hasAnyPermission(user, ['view_attendance'])) return jsonError('Insufficient permissions', 403);
    const sp = new URL(req.url).searchParams;
    const month = parseInt(sp.get('month') || ''), year = parseInt(sp.get('year') || '');
    if (!(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2100)) return jsonError('Pick a month and a year', 422);
    const search = (sp.get('search') || '').trim().toLowerCase(), dept = (sp.get('department') || '').trim();
    const oneCode = (sp.get('emp_code') || '').trim();

    const excluded = await employeeCodesWithout('in_attendance');
    const excludeSql = excluded.length ? `AND e.status NOT IN (${excluded.map(() => '?').join(',')})` : '';
    let people = await query<RowDataPacket[]>(
      `SELECT e.emp_code, MAX(e.full_name) AS name, COALESCE(NULLIF(MAX(asm.department), ''), ${deptSqlFor('MAX(e.designation)')}) AS department
       FROM employees e LEFT JOIN attendance_summary asm ON asm.employee_code = e.emp_code AND MONTH(asm.attendance_from_date) = ? AND YEAR(asm.attendance_from_date) = ?
       WHERE e.is_deleted = 0 ${excludeSql} GROUP BY e.emp_code ORDER BY name`,
      [month, year, ...excluded]
    );
    people = people.filter(p => (!search || `${p.name || ''} ${p.emp_code}`.toLowerCase().includes(search)) && (!dept || p.department === dept));
    const f = await monthFigures(month, year);
    const co = (await query<RowDataPacket[]>('SELECT company_name FROM company_settings LIMIT 1'))[0] || {};

    const PDFDocument = (await import('pdfkit')).default as any;
    // ?emp_code=: one employee, the month in numbers and every day of it (portrait)
    if (oneCode) {
      const emp = (await query<RowDataPacket[]>('SELECT emp_code, full_name, designation FROM employees WHERE emp_code = ? AND is_deleted = 0', [oneCode]))[0];
      if (!emp) return jsonError('Employee not found', 404);
      const rows = await query<RowDataPacket[]>(
        "SELECT DATE_FORMAT(attendance_date, '%d-%m-%Y') AS d, DATE_FORMAT(attendance_date, '%Y-%m-%d') AS iso, day, in_time, out_time, working_hours, status, remark FROM attendance WHERE emp_code = ? AND MONTH(attendance_date) = ? AND YEAR(attendance_date) = ? ORDER BY attendance_date",
        [oneCode, month, year]);
      // one line for a day: HR's manual entry first, then the row that has the OUT time
      const rank = (r: any) => (String(r.remark || '').startsWith('Manual entry') ? 2 : 0) + (r.out_time ? 1 : 0);
      const byDay = new Map<string, any>();
      for (const r of rows) { const had = byDay.get(r.iso); if (!had || rank(r) > rank(had)) byDay.set(r.iso, r); }
      const days = [...byDay.values()];
      const chg = await changesForMonth(month, year, oneCode);
      const wasOf = (dd: string) => { const c = (chg[`${oneCode}|${dd}`] || []).slice(-1)[0]; if (!c) return ''; const part = (s: any) => (!s ? 'no record' : [s.in || s.out ? `${s.in || '--:--'}-${s.out || '--:--'}` : '', s.status].filter(Boolean).join(' ')); return ` (was ${part(c.from)})`; };
      const x0 = f.byCode.get(oneCode) || emptyFigures(f.total_days, f.working_days, f.expected_hours);
      const d1 = new PDFDocument({ size: 'A4', margin: 36 });
      const ch: Buffer[] = [];
      d1.on('data', (c: Buffer) => ch.push(c));
      const fin = new Promise<Buffer>(res => d1.on('end', () => res(Buffer.concat(ch))));
      const L = 36, R = d1.page.width - 36, Wd = R - L, B = d1.page.height - 44;
      d1.fillColor('#0f172a').font('Helvetica-Bold').fontSize(16).text(latin(`Attendance - ${MONTHS[month - 1]} ${year}`), L, 36, { width: Wd });
      d1.fillColor('#334155').font('Helvetica').fontSize(10).text(latin(`${emp.full_name || ''}  (${emp.emp_code})${emp.designation ? '  |  ' + emp.designation : ''}${co.company_name ? '  |  ' + co.company_name : ''}`), L, 58, { width: Wd });
      const boxes: [string, string][] = [['Total days', String(x0.total_days)], ['Working days', String(x0.working_days)], ['Absent', n1(x0.absent)], ['Work from home', n1(x0.wfh)], ['Weekly off', n1(x0.week_off)], ['Casual leave', n1(x0.cl)], ['Unpaid leave', n1(x0.upl)], ['Leave', n1(x0.leave)], ['Present', n1(x0.present)], ['Hours expected', `${n1(x0.expected_hours)}`], ['Hours worked', n1(x0.worked_hours)]];
      const bw = Wd / 4 - 6;
      boxes.forEach(([k, v], i) => {
        const bx = L + (i % 4) * (bw + 8), by = 84 + Math.floor(i / 4) * 44;
        d1.roundedRect(bx, by, bw, 38, 5).lineWidth(0.6).strokeColor('#e2e8f0').stroke();
        d1.fillColor('#64748b').font('Helvetica').fontSize(8).text(k, bx + 8, by + 6, { width: bw - 16, lineBreak: false });
        d1.fillColor('#0f172a').font('Helvetica-Bold').fontSize(14).text(v, bx + 8, by + 18, { width: bw - 16, lineBreak: false });
      });
      d1.fillColor('#94a3b8').font('Helvetica').fontSize(7.5).text(`Working days = days of the month except the weekly offs; hours expected = working days x ${f.daily} hours a day.`, L, 220, { width: Wd });
      const cw = [64, 60, 46, 46, 46, 46, Wd - 308];
      const hd = (y0: number) => { d1.rect(L, y0, Wd, 18).fill('#f1f5f9'); let x = L; d1.fillColor('#334155').font('Helvetica-Bold').fontSize(8); ['Date', 'Day', 'In', 'Out', 'Hours', 'Status', 'Remark'].forEach((t, i) => { d1.text(t, x + 4, y0 + 5, { width: cw[i] - 8, lineBreak: false }); x += cw[i]; }); return y0 + 18; };
      let yy = hd(238);
      for (const r of days) {
        if (yy + 16 > B) { d1.addPage(); yy = hd(36); }
        const t5 = (v: any) => (v ? String(v).slice(0, 5) : '-');
        const cells = [r.d, String(r.day || '').slice(0, 9), t5(r.in_time), t5(r.out_time), n1(r.working_hours || 0), String(r.status || '-'), latin(cleanRemark(r.remark) + wasOf(r.iso))];
        let x = L; d1.fillColor('#1e293b').font('Helvetica').fontSize(8.5);
        cells.forEach((t, i) => { d1.text(t, x + 4, yy + 4, { width: cw[i] - 8, lineBreak: false, ellipsis: true }); x += cw[i]; });
        d1.moveTo(L, yy + 16).lineTo(R, yy + 16).lineWidth(0.4).strokeColor('#e2e8f0').stroke();
        yy += 16;
      }
      if (!days.length) d1.fillColor('#94a3b8').font('Helvetica').fontSize(10).text('No attendance is recorded for this month.', L, yy + 10);
      d1.end();
      const b1 = await fin;
      return new Response(b1, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${pdfName([emp.full_name, 'Attendance', MONTHS[month - 1] + '-' + year, emp.emp_code])}.pdf"` } });
    }
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 28 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>(res => doc.on('end', () => res(Buffer.concat(chunks))));

    const left = 28, right = doc.page.width - 28, width = right - left, bottom = doc.page.height - 36;
    const cols: [string, number, 'left' | 'center'][] = [
      ['#', 26, 'center'], ['Emp code', 58, 'left'], ['Employee', 150, 'left'], ['Department', 100, 'left'], ['Total days', 52, 'center'], ['Working days', 58, 'center'],
      ['Present', 46, 'center'], ['Absent', 44, 'center'], ['WFH', 38, 'center'], ['Weekly off', 46, 'center'], ['CL', 34, 'center'], ['UPL', 34, 'center'], ['Leave', 40, 'center'], ['Expected hrs', 60, 'center'], ['Worked hrs', 60, 'center'],
    ];
    const scale = width / cols.reduce((a, c) => a + c[1], 0);
    const w = cols.map(c => c[1] * scale);
    const head = () => {
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(15).text(latin(`Attendance Summary - ${MONTHS[month - 1]} ${year}`), left, 28, { width });
      doc.fillColor('#475569').font('Helvetica').fontSize(9).text(latin(`${co.company_name || ''}   |   Total days ${f.total_days}   |   Working days ${f.working_days} (weekly offs left out)   |   ${f.daily} hours a day = ${n1(f.expected_hours)} hours expected`), left, 48, { width });
      return 68;
    };
    const tableHead = (y: number) => {
      doc.rect(left, y, width, 20).fill('#f1f5f9');
      let x = left;
      doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8);
      cols.forEach((c, i) => { doc.text(c[0], x + 4, y + 6, { width: w[i] - 8, align: c[2], lineBreak: false }); x += w[i]; });
      return y + 20;
    };
    let y = tableHead(head());
    people.forEach((p, i) => {
      if (y + 18 > bottom) { doc.addPage(); y = tableHead(head()); }
      const x0 = f.byCode.get(p.emp_code) || emptyFigures(f.total_days, f.working_days, f.expected_hours);
      if (i % 2 === 1) doc.rect(left, y, width, 18).fill('#fafafa');
      const cells = [String(i + 1), p.emp_code, latin(p.name), latin(p.department || '-'), String(x0.total_days), String(x0.working_days), n1(x0.present), n1(x0.absent), n1(x0.wfh), n1(x0.week_off), n1(x0.cl), n1(x0.upl), n1(x0.leave), n1(x0.expected_hours), n1(x0.worked_hours)];
      let x = left;
      doc.fillColor('#1e293b').font('Helvetica').fontSize(8.5);
      cells.forEach((t, k) => { doc.text(t, x + 4, y + 5, { width: w[k] - 8, align: cols[k][2], lineBreak: false, ellipsis: true }); x += w[k]; });
      doc.moveTo(left, y + 18).lineTo(right, y + 18).lineWidth(0.4).strokeColor('#e2e8f0').stroke();
      y += 18;
    });
    if (!people.length) doc.fillColor('#94a3b8').font('Helvetica').fontSize(10).text('No employee for these filters.', left, y + 10);
    doc.fillColor('#94a3b8').font('Helvetica').fontSize(7.5).text(`Made on ${new Date().toLocaleDateString('en-GB')}. Present counts half days as halves; Leave counts casual / unpaid leave days (a half leave is a half).`, left, doc.page.height - 26, { width, lineBreak: false });
    doc.end();
    const buf = await done;
    return new Response(buf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${pdfName(['Attendance-Summary', MONTHS[month - 1] + '-' + year])}.pdf"` } });
  } catch (e: any) { return jsonError(e, 500); }
}

export const GET = withApiLog(GET_handler);

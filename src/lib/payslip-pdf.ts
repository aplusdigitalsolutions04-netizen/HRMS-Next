// The PDF is made by a headless browser (best looking). Hosts that cannot run one (many shared hosts) get the same payslip
// drawn directly with pdfkit instead, so view and download always work.

const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];

function fmt(v: any) { return Number(v || 0).toFixed(2); }
function fmtDate(v: any) {
  if (!v) return 'N/A';
  try { return new Date(v).toLocaleDateString('en-GB').replace(/\//g, '-'); } catch { return 'N/A'; }
}

// Indian-numbering (lakh/crore) amount-to-words, e.g. 45000 -> "Forty Five Thousand"
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
}
function threeDigits(n: number): string {
  if (n < 100) return twoDigits(n);
  return ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + twoDigits(n % 100) : '');
}
function numberToWords(num: number): string {
  num = Math.round(num);
  if (num === 0) return 'Zero';
  const crore = Math.floor(num / 10000000); num %= 10000000;
  const lakh = Math.floor(num / 100000); num %= 100000;
  const thousand = Math.floor(num / 1000); num %= 1000;
  const rest = num;
  const parts: string[] = [];
  if (crore) parts.push(threeDigits(crore) + ' Crore');
  if (lakh) parts.push(threeDigits(lakh) + ' Lakh');
  if (thousand) parts.push(threeDigits(thousand) + ' Thousand');
  if (rest) parts.push(threeDigits(rest));
  return parts.join(' ');
}

// The Salary Sheet row of the payslip's month: kept inside the payslip when it was made (sheet_json). A payslip made before that is read from the sheet
// of its month when it is drawn (nothing is saved), and gets its leave lines (leave_info_set is 0) from it too.
async function withSheetInfo(p: any, needSheet: boolean) {
  let q = p;
  if (!q.sheet) {
    try { if (q.sheet_json) q = { ...q, sheet: typeof q.sheet_json === 'string' ? JSON.parse(q.sheet_json) : q.sheet_json }; } catch { /* read again below */ }
  }
  const needLeave = Number(q.leave_info_set) !== 1;
  if ((q.sheet || !needSheet) && !needLeave) return q;
  try {
    const { computeSalarySheet } = await import('./salary-sheet');
    const [r] = await computeSalarySheet(Number(q.month), Number(q.year), String(q.emp_code));
    if (!r) return q;
    if (needLeave) q = { ...q, leave_availed: Math.round((r.cl_month + r.upl_month) * 100) / 100, casual_leave: r.cl_month, earned_leave: r.el_credited, el_balance: r.el_balance, cl_left: r.cl_left };
    if (!q.sheet) q = { ...q, sheet: r };
    return q;
  } catch { return q; }
}

import { getPayslipLayout, buildSections } from './payslip-layout';
import { titleCase } from './name-case';

export interface PayslipData {
  el_balance?: number; cl_left?: number; leave_info_set?: number; sheet_json?: string | null;  // the leave lines, and the Salary Sheet row of the month kept in the payslip
  emp_code: string; month: number; year: number;
  basic_pay: number; hra: number; conveyance_allowance: number; food_vouchers: number;
  medical_insurance: number; other_deductions: number; incentives: number; el_encashment: number;
  gross_salary: number; total_deductions: number; total_adjustments: number; net_salary: number;
  paid_days: number; extra_work_days?: number; extra_work_pay?: number; variable_pay?: number; extra_components?: string | { label: string; amount: number; type?: string }[] | null; leave_availed: number; casual_leave: number; earned_leave: number;
  // employee fields
  full_name?: string; designation?: string; pay_mode?: string; date_of_joining?: string;
  account_number?: string; bank_name?: string; location?: string; pan?: string; uan?: string;
  // company fields
  company_name?: string; company_address?: string; company_logo?: string;
  prepared_by?: string; authorised_by?: string; prepared_signature?: string; authorised_signature?: string;
}

export async function generatePDF(p0: PayslipData): Promise<Buffer> {
  const layout = await getPayslipLayout();   // Masters > Payslip Layout: which lines the payslip shows
  const p: any = await withSheetInfo(p0, layout.some(l => l.show && l.source.startsWith('sheet:')));
  const monthLabel = monthNames[p.month - 1] || String(p.month);
  const net = Number(p.net_salary || 0);
  const paise = Math.round(net * 100) % 100;
  const netWords = net > 0 ? 'Rupees ' + numberToWords(Math.floor(Math.round(net * 100) / 100)) + (paise ? ' and ' + twoDigits(paise) + ' Paise' : '') + ' Only' : '-';

  const esc = (v: any) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // The structure the company asked for: name and address with the logo, employee details, the month, days and leave,
  // Particulars beside Deductions, Net Salary and in words, then the footer. A zero amount is printed as "-".
  // What the layout calls Adjustments (incentive, EL encashment, extra work ...) is money added, so it is under Particulars.
  const FIXED_INFO = ['paid_days', 'leave_availed', 'casual_leave', 'earned_leave'];   // printed in their own places below
  const parts = buildSections(p, layout.filter(l => !(l.section === 'info' && FIXED_INFO.includes(l.source))), esc);
  type Cell = [string, string];
  const money = (v: any) => {
    const n = Math.round(Number(v || 0) * 100) / 100;
    return n ? n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }) : '-';
  };
  const count = (v: any) => String(Math.round(Number(v || 0) * 100) / 100);
  const earnings: Cell[] = [...parts.earnings, ...parts.adjustments].map(c => [c[0], money(c[1])]);
  const deductions: Cell[] = parts.deductions.map(c => [c[0], money(c[1])]);
  const totalEarnings = money(Number(p.gross_salary || 0) + Number(p.total_adjustments || 0));
  const totalDeductions = money(p.total_deductions);
  const shown = (v: any) => (v === undefined || v === null || v === '' || v === 'N/A' ? '-' : String(v));
  const doj = (() => { const d = p.date_of_joining ? new Date(p.date_of_joining) : null; return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '-'; })();
  const left: Cell[] = [['Employee Name', shown(titleCase(p.full_name))], ['Employee ID', shown(p.emp_code)], ['Date of Joining', doj], ['Location', shown(titleCase(p.location))], ['PAN', shown(p.pan)]];
  const right: Cell[] = [['Designation', shown(titleCase(p.designation))], ['PayMode', shown(p.pay_mode || 'Bank')], ['Account No', shown(p.account_number)], ['Bank Name', shown(p.bank_name)], ['UAN', shown(p.uan)]];
  const paidDays = count(p.paid_days), availed = count(p.leave_availed);
  // EL is printed only when some is given this month: with a Quarterly (or longer) EL period the months in between show no EL at all
  const leaves: Cell[] = [['CL', count(p.casual_leave)], ...(Number(p.earned_leave) > 0 ? [['EL', count(p.earned_leave)] as Cell] : [])];
  const extra: Cell[] = parts.info;   // any other line switched on in Payslip Layout
  const rowCount = Math.max(earnings.length, deductions.length, 1);
  const period = `${String(monthLabel).slice(0, 3).toUpperCase()}-${String(p.year).slice(-2)}`;

  const detailRows = left.map((l, i) => `<tr><td>${l[0]}:</td><td${i === 0 ? ' class="b"' : ''}>${esc(l[1])}</td><td>${right[i][0]}:</td><td>${esc(right[i][1])}</td></tr>`).join('');
  const side = (c?: Cell) => (c ? `<td>${c[0]}</td><td class="amt">${c[1]}</td>` : '<td></td><td></td>');
  let bodyRows = '';
  for (let i = 0; i < rowCount; i++) bodyRows += `<tr>${side(earnings[i])}${side(deductions[i])}<td></td></tr>`;
  const extraRows = extra.length ? `<div class="leaves">${extra.map(c => `<span><b>${c[0]}:</b> ${c[1]}</span>`).join('')}</div>` : '';

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <style>
        * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        @page { size: A4; }
        html, body { background: #fff; color-scheme: light; }
        body { font-family: Calibri, 'Segoe UI', Arial, 'Helvetica Neue', sans-serif; color: #000; margin: 0; padding: 8px 22px; font-size: 13px; line-height: 1.4; }
        .slip { page-break-inside: avoid; }
        .header { display: flex; align-items: center; gap: 12px; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 10px 4px 4px; }
        .company { flex: 1; text-align: left; min-width: 0; }
        .company-name { font-size: 23px; font-weight: 700; }
        .company-address { font-size: 11.5px; font-weight: 700; white-space: pre-line; }
        .logo { width: 320px; max-height: 110px; object-fit: contain; object-position: right center; flex-shrink: 0; }
        table { width: 100%; border-collapse: collapse; table-layout: fixed; }
        td, th { padding: 1.5px 4px; text-align: left; vertical-align: top; word-break: break-word; }
        .details { border-bottom: 1.5px solid #000; }
        .b { font-weight: 700; }
        .title { text-align: center; font-weight: 700; font-size: 16px; padding: 2px 0 24px; }
        .days { display: flex; border-bottom: 1.5px solid #000; padding: 2px 4px; }
        .days span:nth-child(1) { width: 24%; } .days span:nth-child(2) { width: 36%; text-align: center; } .days span:nth-child(3) { width: 24%; } .days span:nth-child(4) { width: 16%; }
        .leaves { display: flex; flex-wrap: wrap; border-bottom: 1.5px solid #000; padding: 1px 4px; }
        .leaves span { width: 20%; }
        .leaves b { display: inline-block; min-width: 38px; }
        .pay th { background: #f0f0f0; border-bottom: 1.5px solid #000; }
        .pay tbody td:nth-child(3), .pay thead th:nth-child(2) { padding-left: 14px; }
        .pay .amt { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
        .pay tr.total td { font-weight: 700; border-top: 1.5px solid #000; border-bottom: 4px double #000; }
        .net { display: flex; margin-top: 22px; background: #f0f0f0; border-bottom: 1.5px solid #000; padding: 2px 4px; }
        .net span:first-child { width: 29%; } .net span:last-child { width: 11%; text-align: right; font-weight: 700; white-space: nowrap; }
        .words { display: flex; padding: 9px 4px 12px; border-bottom: 1.5px solid #000; }
        .words span:first-child { width: 19%; flex-shrink: 0; } .words span:last-child { font-weight: 700; }
        .foot { display: flex; justify-content: space-between; padding: 22px 14px 0 4px; font-weight: 700; }
      </style>
    </head>
    <body>
      <div class="slip">
      <div class="header">
        <div class="company">
          <div class="company-name">${esc(p.company_name || '')}</div>
          <div class="company-address">${esc(p.company_address)}</div>
        </div>
        ${p.company_logo ? `<img class="logo" src="${p.company_logo}" />` : ''}
      </div>
      <table class="details"><colgroup><col style="width:19%"><col style="width:41%"><col style="width:12%"><col style="width:28%"></colgroup>${detailRows}</table>
      <div class="title">PAYSLIP FOR THE MONTH OF ${period}</div>
      <div class="days"><span>No of Paid Days:</span><span>${paidDays}</span><span>Leaves Availed:</span><span>${availed}</span></div>
      <div class="days">${leaves.map(c => `<span>${c[0]}:</span><span>${c[1]}</span>`).join('')}</div>
      ${extraRows}
      <table class="pay">
        <colgroup><col style="width:29%"><col style="width:11%"><col style="width:22%"><col style="width:13%"><col style="width:25%"></colgroup>
        <thead><tr><th colspan="2">Particulars</th><th colspan="3">Deductions</th></tr></thead>
        <tbody>
          ${bodyRows}
          <tr class="total"><td>Total Payable</td><td class="amt">${totalEarnings}</td><td>Total Deductions</td><td class="amt">${totalDeductions}</td><td></td></tr>
        </tbody>
      </table>
      <div class="net"><span>Net Salary:</span><span>${money(net)}</span></div>
      <div class="words"><span>Net Salary in Words:</span><span>${netWords}</span></div>
      <div class="foot"><span>System Generated, Signature Not Required</span><span>Authorised Signatory</span></div>
      </div>
    </body>
    </html>
  `;

  try {
    return await withBrowser(html);
  } catch (e: any) {
    console.error('[payslip-pdf] the PDF browser is not available, using the built-in PDF writer:', String(e?.message || e).split(/\r?\n/)[0]);
    return drawPayslipWithPdfKit(p, { left, right, paidDays, availed, leaves, extra, earnings, deductions, rowCount, totalEarnings, totalDeductions, netText: money(net), netWords, period });
  }
}

async function withBrowser(html: string): Promise<Buffer> {
  const puppeteer = (await import('puppeteer')).default;
  // a host that cannot start the browser should fail fast, not hang
  const browser: any = await Promise.race([
    puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('the PDF browser did not start in time')), 25000)),
  ]);
  try {
    const page = await browser.newPage();
    // Wait for the logo/signature images so they aren't missing from the PDF.
    await page.setContent(html, { waitUntil: 'load' });
    const pdfBuffer = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '5mm', right: '5mm' } });
    return Buffer.from(pdfBuffer);
  } finally {
    await browser.close().catch(() => {});
  }
}

// ---- built-in writer (no browser needed): same sections as the page above ----
// pdfkit reads PNG and JPEG itself; another kind of picture (such as WebP) is turned into PNG first when sharp is there
const dataImage = async (v?: string): Promise<Buffer | null> => {
  const m = v && /^data:image\/([a-z+.-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(v);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (/^(png|jpe?g)$/i.test(m[1])) return buf;
  try { const sharp = (await import('sharp')).default; return await sharp(buf).png().toBuffer(); } catch { return null; }
};
// the standard PDF fonts hold Latin letters only; anything else would print as junk
const latin = (v: any) => String(v ?? '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/[^\x20-\x7e\xa0-\xff]/g, '');

type Pair = [string, string];
async function drawPayslipWithPdfKit(p: PayslipData, t: { left: Pair[]; right: Pair[]; paidDays: string; availed: string; leaves: Pair[]; extra: Pair[]; earnings: Pair[]; deductions: Pair[]; rowCount: number; totalEarnings: string; totalDeductions: string; netText: string; netWords: string; period: string }): Promise<Buffer> {
  const PDFDocument = (await import('pdfkit')).default as any;
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `Payslip ${p.emp_code} ${p.month}/${p.year}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });

  const X = 28, W = 539;
  let y = 30;
  const txt = (str: any, x: number, yy: number, w: number, bold = false, size = 9.5, o: any = {}) =>
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor('#000').text(latin(str), x, yy, { width: w, lineBreak: false, ellipsis: true, ...o });
  const rule = (yy: number) => doc.moveTo(X, yy).lineTo(X + W, yy).lineWidth(1.1).strokeColor('#000').stroke();

  // header
  rule(y);
  const logo = await dataImage(p.company_logo);
  const nameW = logo ? W - 240 : W - 6;
  txt(p.company_name || '', X + 3, y + 22, nameW, true, 17);
  doc.font('Helvetica-Bold').fontSize(8).text(latin(p.company_address || ''), X + 3, y + 45, { width: nameW, height: 30 });
  if (logo) { try { doc.image(logo, X + W - 232, y + 5, { fit: [230, 70], align: 'right', valign: 'center' }); } catch { /* a logo that cannot be read is left out */ } }
  y += 80;
  rule(y);

  // employee details
  y += 3;
  t.left.forEach(([k, v], i) => {
    txt(`${k}:`, X + 3, y, 98); txt(v, X + 104, y, 215, i === 0);
    txt(`${t.right[i][0]}:`, X + 326, y, 68); txt(t.right[i][1], X + 396, y, W - 398);
    y += 14;
  });
  rule(y);
  txt(`PAYSLIP FOR THE MONTH OF ${t.period}`, X, y + 4, W, true, 12, { align: 'center' });
  y += 42;

  // days and leave
  txt('No of Paid Days:', X + 3, y, 120); txt(t.paidDays, X + 135, y, 180, false, 9.5, { align: 'center' });
  txt('Leaves Availed:', X + 326, y, 90); txt(t.availed, X + 440, y, 60);
  y += 13; rule(y);
  const cellsRow = (cells: Pair[]) => {
    for (let i = 0; i < cells.length; i += 5) {
      cells.slice(i, i + 5).forEach(([k, v], n) => { txt(`${k}:`, X + 3 + n * (W / 5), y + 3, 70, true); txt(v, X + 3 + n * (W / 5) + Math.max(36, doc.widthOfString(`${latin(k)}:`) + 6), y + 3, 40); });
      y += 14;
    }
    rule(y);
  };
  // CL and EL sit in the same columns as Paid Days and Leaves Availed above
  t.leaves.forEach(([k, v], n) => {
    if (n === 0) { txt(`${k}:`, X + 3, y + 3, 120); txt(v, X + 135, y + 3, 180, false, 9.5, { align: 'center' }); }
    else { txt(`${k}:`, X + 326, y + 3, 90); txt(v, X + 440, y + 3, 60); }
  });
  y += 14; rule(y);
  if (t.extra.length) cellsRow(t.extra);

  // particulars beside deductions
  doc.rect(X, y, W, 15).fill('#f0f0f0');
  rule(y);
  txt('Particulars', X + 3, y + 3.5, 140, true); txt('Deductions', X + 221, y + 3.5, 140, true);
  y += 15; rule(y); y += 3;
  for (let i = 0; i < t.rowCount; i++) {
    const a = t.earnings[i], b = t.deductions[i];
    if (a) { txt(a[0], X + 3, y, 150); txt(a[1], X + 145, y, 68, false, 9.5, { align: 'right' }); }
    if (b) { txt(b[0], X + 221, y, 112); txt(b[1], X + 334, y, 68, false, 9.5, { align: 'right' }); }
    y += 14;
  }
  rule(y);
  txt('Total Payable', X + 3, y + 3, 140, true); txt(t.totalEarnings, X + 145, y + 3, 68, true, 9.5, { align: 'right' });
  txt('Total Deductions', X + 221, y + 3, 112, true); txt(t.totalDeductions, X + 334, y + 3, 68, true, 9.5, { align: 'right' });
  y += 16; rule(y); rule(y + 2.6);

  // net salary
  y += 22;
  doc.rect(X, y, W, 16).fill('#f0f0f0');
  txt('Net Salary:', X + 3, y + 4, 140); txt(t.netText, X + 145, y + 4, 68, true, 9.5, { align: 'right' });
  y += 16; rule(y);
  txt('Net Salary in Words:', X + 3, y + 9, 105); txt(t.netWords, X + 112, y + 9, W - 114, true);
  y += 30; rule(y);
  txt('System Generated, Signature Not Required', X + 3, y + 20, 300, true);
  txt('Authorised Signatory', X + W - 190, y + 20, 182, true, 9.5, { align: 'right' });
  doc.end();
  return done;
}

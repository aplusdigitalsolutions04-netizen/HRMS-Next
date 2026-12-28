// @ts-nocheck
import { query } from './db';
import { RowDataPacket } from 'mysql2';

// What the payslip shows (Masters > Payslip Layout): the lines of the four parts (info at the top, earnings, deductions, adjustments), in what order,
// with what name, and whether each is shown. A line takes its value from the payslip itself, or from any column of the Salary Sheet of that month
// ("sheet:<column>"), so a new thing can be put on the payslip by linking it here.
export type Section = 'info' | 'earnings' | 'deductions' | 'adjustments';
export type Kind = 'amount' | 'number';
export interface LayoutLine { id: string; source: string; section: Section; label: string; show: boolean; hideZero: boolean; kind: Kind }

export const SECTIONS: { key: Section; title: string }[] = [
  { key: 'info', title: 'Days and leave (under the title)' },
  { key: 'earnings', title: 'Earnings' },
  { key: 'deductions', title: 'Deductions' },
  { key: 'adjustments', title: 'Adjustments (printed under Earnings)' },
];

// the columns of the Salary Sheet that can be linked
export const SHEET_FIELDS: { field: string; label: string; kind: Kind; section: Section }[] = [
  { field: 'month_days', label: 'Month days', kind: 'number', section: 'info' },
  { field: 'paid_days', label: 'Paid days', kind: 'number', section: 'info' },
  { field: 'unpaid_days', label: 'Unpaid days', kind: 'number', section: 'info' },
  { field: 'cl_month', label: 'Casual Leave taken this month', kind: 'number', section: 'info' },
  { field: 'upl_month', label: 'Unpaid Leave taken this month', kind: 'number', section: 'info' },
  { field: 'cl_used', label: 'Casual Leave used this year', kind: 'number', section: 'info' },
  { field: 'cl_left', label: 'Casual Leave left', kind: 'number', section: 'info' },
  { field: 'el_days', label: 'EL days (typed for the month)', kind: 'number', section: 'info' },
  { field: 'el_earned', label: 'EL earned this month', kind: 'number', section: 'info' },
  { field: 'el_credited', label: 'EL given this month', kind: 'number', section: 'info' },
  { field: 'el_balance', label: 'EL balance', kind: 'number', section: 'info' },
  { field: 'extra_work_days', label: 'Extra Work days', kind: 'number', section: 'info' },
  { field: 'salary', label: 'Full monthly salary', kind: 'amount', section: 'info' },
  { field: 'per_day_salary', label: 'Per day salary', kind: 'amount', section: 'info' },
  { field: 'net_payable', label: 'Net payable (salary for the paid days)', kind: 'amount', section: 'earnings' },
  { field: 'insurance', label: 'Insurance', kind: 'amount', section: 'deductions' },
  { field: 'other_deductions', label: 'Other deductions', kind: 'amount', section: 'deductions' },
  { field: 'statutory_total', label: 'Statutory deductions (PF, ESI, TDS ...)', kind: 'amount', section: 'deductions' },
  { field: 'employer_contrib', label: "Company's share (PF, ESI ...)", kind: 'amount', section: 'info' },
  { field: 'incentive', label: 'Incentive / Payback', kind: 'amount', section: 'adjustments' },
  { field: 'variable_pay', label: 'Variable pay', kind: 'amount', section: 'adjustments' },
  { field: 'el_pay', label: 'EL pay', kind: 'amount', section: 'adjustments' },
  { field: 'extra_work_pay', label: 'Extra Work pay', kind: 'amount', section: 'adjustments' },
  { field: 'total_deductions', label: 'Total deductions', kind: 'amount', section: 'deductions' },
  { field: 'total_adjustments', label: 'Total adjustments', kind: 'amount', section: 'adjustments' },
  { field: 'final_salary', label: 'Final salary transfer', kind: 'amount', section: 'info' },
];

// the lines the payslip has had from the start (read from the payslip itself)
const BUILTIN: { source: string; section: Section; label: string; kind: Kind; show: boolean; hideZero: boolean }[] = [
  { source: 'paid_days', section: 'info', label: 'No of Paid Days', kind: 'number', show: true, hideZero: false },
  { source: 'leave_availed', section: 'info', label: 'Leave Availed', kind: 'number', show: true, hideZero: false },
  { source: 'casual_leave', section: 'info', label: 'Casual Leave', kind: 'number', show: true, hideZero: false },
  { source: 'earned_leave', section: 'info', label: 'Earned Leave', kind: 'number', show: true, hideZero: false },
  { source: 'el_balance', section: 'info', label: 'EL Balance', kind: 'number', show: false, hideZero: false },
  { source: 'cl_left', section: 'info', label: 'CL Left (this year)', kind: 'number', show: false, hideZero: false },
  { source: 'basic_pay', section: 'earnings', label: 'Basic Pay', kind: 'amount', show: true, hideZero: false },
  { source: 'hra', section: 'earnings', label: 'House Rent Allowance', kind: 'amount', show: true, hideZero: false },
  { source: 'conveyance_allowance', section: 'earnings', label: 'Conveyance Allowance', kind: 'amount', show: true, hideZero: false },
  { source: 'food_vouchers', section: 'earnings', label: 'Food Vouchers', kind: 'amount', show: true, hideZero: false },
  { source: 'custom_earnings', section: 'earnings', label: 'The extra earning columns of the salary structure', kind: 'amount', show: true, hideZero: false },
  { source: 'medical_insurance', section: 'deductions', label: 'Medical Insurance', kind: 'amount', show: true, hideZero: false },
  { source: 'rest_deductions', section: 'deductions', label: 'Other Deductions', kind: 'amount', show: true, hideZero: true },   // everything taken off except the insurance (other deductions, statutory deductions ...), only when there is any
  { source: 'other_deductions', section: 'deductions', label: 'Others', kind: 'amount', show: false, hideZero: false },
  { source: 'other_lines', section: 'deductions', label: 'Statutory and other deductions', kind: 'amount', show: false, hideZero: false },
  { source: 'total_deductions', section: 'deductions', label: 'Total Deductions', kind: 'amount', show: false, hideZero: false },   // the Total under the Deductions is printed by itself; a line here would say the same twice
  { source: 'incentives', section: 'adjustments', label: 'Incentive', kind: 'amount', show: true, hideZero: false },
  { source: 'el_encashment', section: 'adjustments', label: 'EL Encash', kind: 'amount', show: true, hideZero: false },
  { source: 'custom_adjustments', section: 'adjustments', label: 'The extra adjustment columns of the salary structure', kind: 'amount', show: true, hideZero: false },
  { source: 'extra_work_pay', section: 'adjustments', label: 'Extra Work', kind: 'amount', show: true, hideZero: true },
  { source: 'variable_pay', section: 'adjustments', label: 'Variable Pay', kind: 'amount', show: true, hideZero: true },
];
export const BUILTIN_SOURCES = BUILTIN.map(b => b.source);
export const MAX_LABEL = 60;

export const defaultLayout = (): LayoutLine[] => BUILTIN.map(b => ({ id: b.source, ...b }));

const KEY = 'payslip_layout';
const cleanLine = (x: any): LayoutLine | null => {
  if (!x || typeof x !== 'object') return null;
  const source = String(x.source || '');
  const built = BUILTIN.find(b => b.source === source);
  const sheet = source.startsWith('sheet:') ? SHEET_FIELDS.find(f => f.field === source.slice(6)) : null;
  if (!built && !sheet) return null;
  const section: Section = (['info', 'earnings', 'deductions', 'adjustments'].includes(x.section) ? x.section : (built ? built.section : sheet!.section)) as Section;
  const label = String(x.label ?? '').replace(/[<>]/g, '').trim().slice(0, MAX_LABEL) || (built ? built.label : sheet!.label);
  return {
    id: String(x.id || source).slice(0, 60), source, section: built ? built.section : section, label,
    show: x.show !== false, hideZero: !!x.hideZero, kind: built ? built.kind : (x.kind === 'number' ? 'number' : x.kind === 'amount' ? 'amount' : sheet!.kind),
  };
};

// the saved layout; a line the payslip has from the start that is missing from it is put back (a new version of the app may add some)
export function mergeLayout(saved: any): LayoutLine[] {
  const list: LayoutLine[] = Array.isArray(saved) ? saved.map(cleanLine).filter(Boolean) as LayoutLine[] : [];
  const seen = new Set<string>(), out: LayoutLine[] = [];
  for (const l of list) { if (seen.has(l.id)) continue; seen.add(l.id); out.push(l); }
  if (!list.length) return defaultLayout();
  for (const d of defaultLayout()) if (!out.some(l => l.source === d.source)) out.push(d);
  return out;
}

export async function getPayslipLayout(): Promise<LayoutLine[]> {
  try {
    const r = await query<RowDataPacket[]>('SELECT setting_value FROM system_settings WHERE setting_key = ?', [KEY]);
    if (!r[0] || !String(r[0].setting_value || '').trim()) return defaultLayout();
    return mergeLayout(JSON.parse(r[0].setting_value));
  } catch { return defaultLayout(); }
}
export const LAYOUT_KEY = KEY;

const fmt = (v: any) => Number(v || 0).toFixed(2);
const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : '---'; };

// the lines of each part for one payslip. `esc` makes a text safe for the page (the built-in writer takes the same text and clears it again)
export function buildSections(p: any, layout: LayoutLine[], esc: (v: any) => string) {
  let custom: { label: string; amount: number; type: string }[] = [];
  try {
    const parsed = typeof p.extra_components === 'string' ? JSON.parse(p.extra_components) : p.extra_components;
    if (Array.isArray(parsed)) custom = parsed.map((x: any) => ({ label: String(x?.label || '').trim(), amount: Number(x?.amount) || 0, type: x?.type === 'deduction' ? 'deduction' : x?.type === 'adjustment' ? 'adjustment' : 'earning' })).filter(x => x.label);
  } catch { custom = []; }
  const sheet = p.sheet || {};
  const out: Record<Section, [string, string][]> = { info: [], earnings: [], deductions: [], adjustments: [] };

  const value = (l: LayoutLine): number | null => {
    if (l.source.startsWith('sheet:')) { const v = sheet[l.source.slice(6)]; return v === undefined || v === null ? null : Number(v); }
    switch (l.source) {
      case 'rest_deductions': return Math.round((Number(p.total_deductions || 0) - Number(p.medical_insurance || 0)) * 100) / 100;
      case 'other_lines': return Math.round((Number(p.total_deductions || 0) - Number(p.medical_insurance || 0) - Number(p.other_deductions || 0)) * 100) / 100;
      case 'total_deductions': return Number(p.total_deductions || 0);
      default: { const v = p[l.source]; return v === undefined || v === null || v === '' ? null : Number(v); }
    }
  };
  for (const l of layout) {
    if (!l.show) continue;
    if (l.source === 'custom_earnings' || l.source === 'custom_adjustments') {
      const type = l.source === 'custom_earnings' ? 'earning' : 'adjustment';
      for (const c of custom.filter(x => x.type === type)) out[l.section].push([esc(c.label), fmt(c.amount)]);
      continue;
    }
    // each deduction of the salary structure and each statutory one (TDS, EPF, Gratuity ...) on its own line, then what is left as the "Other" line
    if (l.source === 'rest_deductions') {
      const own = custom.filter(x => x.type === 'deduction');
      for (const c of own) out[l.section].push([esc(c.label), fmt(c.amount)]);
      const left = Math.round(((value(l) || 0) - own.reduce((t, c) => t + c.amount, 0)) * 100) / 100;
      out[l.section].push([esc(l.label === 'Other Deductions' ? 'Others' : l.label), fmt(left)]);
      continue;
    }
    const v = value(l);
    if (l.hideZero && !(Number(v) > 0)) continue;
    let label = esc(l.label);
    if (l.source === 'extra_work_pay') label = `${label} (${num(p.extra_work_days || 0)} d)`;
    const text = v === null ? '---' : l.kind === 'number' ? num(v) : fmt(v);
    out[l.section].push([label, text]);
  }
  return out;
}

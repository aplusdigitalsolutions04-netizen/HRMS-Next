import React, { useState, useEffect } from 'react';
import Pagination, { paginate } from '../shared/Pagination';
import { appLocale, currencySymbol } from '@/lib/app-config-client';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const PAGE_SIZE = 10;

// The standard columns of a salary structure. HR can add more of their own (an earning or a
// deduction) under "Configure Split"; they then appear in New Structure as well, and everything
// in New Structure also appears in Configure Split.
// kind: earning = part of the monthly salary (the 100% limit applies), deduction = taken off,
// adjustment = added on top.
const BUILTIN_COMPONENTS = [
  { key: 'basic_pay', label: 'Basic Pay', percent: 50, builtin: true, kind: 'earning' },
  { key: 'hra', label: 'House Rent Allowance', percent: 30, builtin: true, kind: 'earning' },
  { key: 'conveyance_allowance', label: 'Conveyance Allowance', percent: 15, builtin: true, kind: 'earning' },
  { key: 'food_vouchers', label: 'Food Vouchers', percent: 5, builtin: true, kind: 'earning' },
  { key: 'medical_insurance', label: 'Medical Insurance', percent: 0, builtin: true, kind: 'deduction' },
  { key: 'other_deductions', label: 'Other Deductions', percent: 0, builtin: true, kind: 'deduction' },
  { key: 'incentives', label: 'Incentives', percent: 0, builtin: true, kind: 'adjustment' },
  { key: 'el_encashment', label: 'EL Encashment', percent: 0, builtin: true, kind: 'adjustment' },
];
const KIND_PANELS = [
  { kind: 'earning', title: 'Earnings', color: '#15803d' },
  { kind: 'deduction', title: 'Deductions', color: '#b91c1c' },
  { kind: 'adjustment', title: 'Other additions', color: 'var(--brand-dark)' },
];
const newKey = () => 'x_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const num = (v) => parseFloat(v) || 0;
const fmtPct = (v) => String(Math.round(num(v) * 100) / 100);

export default function PayrollSalaryStructures() {
  const [structures, setStructures] = useState([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [revision, setRevision] = useState({ effective_from: '', reason: 'Appraisal', note: '' });   // why and from when a changed structure applies
  const [selectedEmp, setSelectedEmp] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [empSearch, setEmpSearch] = useState('');
  const emptyForm = () => ({ basic_pay: 0, hra: 0, conveyance_allowance: 0, food_vouchers: 0, medical_insurance: 0, other_deductions: 0, incentives: 0, el_encashment: 0, el_frequency_id: '', statutory_off: [], ctc: '', ctc_period: 'monthly', extra: {}, orphans: [] });
  const [form, setForm] = useState(emptyForm());
  const [components, setComponents] = useState(BUILTIN_COMPONENTS);   // the split columns (saved setting)
  const [statRules, setStatRules] = useState([]);                       // the statutory deductions that are switched on (Payroll > Statutory Deductions)
  useEffect(() => { fetch(`${API}/payroll/statutory`, { headers: auth() }).then(r => r.json()).then(d => setStatRules((d.rules || []).filter(x => x.enabled))).catch(() => {}); }, []);
  const [elFrequencies, setElFrequencies] = useState([]);                // the EL Frequencies master (Settings > Payslip Settings)
  useEffect(() => { fetch(`${API}/el-frequencies`, { headers: auth() }).then(r => r.json()).then(d => setElFrequencies(Array.isArray(d.frequencies) ? d.frequencies : [])).catch(() => {}); }, []);
  const [showPercentModal, setShowPercentModal] = useState(false);
  const [splitForm, setSplitForm] = useState(BUILTIN_COMPONENTS);       // being edited in the popup
  const customComponents = components.filter(c => !c.builtin);

  const fetchDefaultPercents = () => {
    fetch(`${API}/settings/payroll`, { headers: auth() })
      .then(r => r.json())
      .then(d => {
        const list = Array.isArray(d.components) && d.components.length ? d.components : BUILTIN_COMPONENTS;
        setComponents(list); setSplitForm(list);
      })
      .catch(() => {});
  };

  useEffect(() => { fetchDefaultPercents(); }, []);

  // The 100% limit is for the salary columns (earnings); deductions and additions are separate.
  const splitTotal = splitForm.filter(c => c.kind === 'earning').reduce((t, c) => t + num(c.percent), 0);
  const setSplitRow = (key, patch) => setSplitForm(list => list.map(c => (c.key === key ? { ...c, ...patch } : c)));
  const addSplitColumn = (kind) => setSplitForm(list => [...list, { key: newKey(), label: '', percent: 0, builtin: false, kind }]);
  const removeSplitColumn = (key) => setSplitForm(list => list.filter(c => c.key !== key));

  const saveSplit = async () => {
    try {
      if (splitTotal > 100.0001) throw new Error(`The salary columns add up to ${fmtPct(splitTotal)}%. They must total at most 100%.`);
      if (splitForm.some(c => !c.builtin && !String(c.label).trim())) throw new Error('Every new column needs a name.');
      const res = await fetch(`${API}/settings/payroll`, {
        method: 'POST',
        headers: { ...auth(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ components: splitForm.map(c => ({ key: c.key, label: String(c.label).trim(), percent: num(c.percent), kind: c.kind })) }),
      });
      if (!res.ok) throw new Error((await res.json()).detail);
      fetchDefaultPercents();
      setShowPercentModal(false);
    } catch (e) { alert(e.message); }
  };

  // Split the entered salary into every split column (Basic, HRA, Conveyance, Food and any
  // custom column) using the configured percentages. Medical insurance, other deductions,
  // incentives and EL encashment are always filled in manually. Fields stay editable
  // afterward, so this is only a starting point.
  const applySplit = () => {
    const salary = parseFloat(form.ctc) || 0;
    const monthly = form.ctc_period === 'annual' ? salary / 12 : salary;
    const part = (pct) => Math.round(monthly * num(pct) / 100 * 100) / 100;
    setForm(f => {
      const next = { ...f, extra: { ...f.extra } };
      for (const c of components) {
        // Deductions / incentives / EL are normally typed by hand: they are filled only when you
        // gave them a % above 0, otherwise whatever is typed stays.
        if (c.builtin && c.kind !== 'earning' && !(num(c.percent) > 0)) continue;
        if (c.builtin) next[c.key] = part(c.percent);
        else next.extra[c.key] = part(c.percent);
      }
      return next;
    });
  };

  const fetchStructures = () => {
    setLoading(true);
    fetch(`${API}/payroll/salary-structures?search=${search}`, { headers: auth() })
      .then(r => r.json())
      .then(d => setStructures(Array.isArray(d) ? d : []))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchStructures(); setPage(1); }, [search]);
  // every added column is listed under its own name, also one that is no longer in the split but still saved on a structure
  const listColumns = [...new Map([...structures.flatMap(customList), ...customComponents].map(c => [c.key, { key: c.key, label: c.label }])).values()];
  const pageItems = paginate(structures, page, pageSize);

  const openCreate = () => {
    setSelectedEmp(null);
    setForm(emptyForm());
    setEmpSearch('');
    setShowModal(true);
    fetch(`${API}/payroll/employees`, { headers: auth() })
      .then(r => r.json())
      .then(d => setEmployees(Array.isArray(d) ? d : []))
      .catch(() => {});
  };

  const openEdit = (ss) => {
    setSelectedEmp(ss);
    // custom column amounts saved on this structure: ones still in the split show as inputs,
    // ones whose column was since removed are kept as they are (never silently dropped)
    let saved = [];
    try { saved = JSON.parse(ss.extra_components || '[]'); } catch { saved = []; }
    const extra = {}; const orphans = [];
    for (const x of Array.isArray(saved) ? saved : []) {
      if (customComponents.some(c => c.key === x.key)) extra[x.key] = num(x.amount);
      else orphans.push({ key: x.key, label: x.label, type: x.type === 'deduction' ? 'deduction' : x.type === 'adjustment' ? 'adjustment' : 'earning', amount: num(x.amount) });
    }
    setForm({
      extra, orphans,
      basic_pay: ss.basic_pay || 0,
      hra: ss.hra || 0,
      conveyance_allowance: ss.conveyance_allowance || 0,
      food_vouchers: ss.food_vouchers || 0,
      medical_insurance: ss.medical_insurance || 0,
      other_deductions: ss.other_deductions || 0,
      incentives: ss.incentives || 0,
      el_encashment: ss.el_encashment || 0,
      el_frequency_id: ss.el_frequency_id || '',
      statutory_off: String(ss.statutory_off || '').split(',').filter(Boolean),
      ctc: ss.ctc || '',
      ctc_period: ss.ctc_period || 'monthly',
    });
    setShowModal(true);
  };

  const handleSave = async () => {
    const empCode = selectedEmp?.emp_code;
    if (!empCode) { alert('Please select an employee'); return; }
    const isEditing = structures.some(s => s.emp_code === empCode);
    try {
      const res = await fetch(`${API}/payroll/salary-structures`, {
        method: isEditing ? 'PUT' : 'POST',
        headers: { ...auth(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          emp_code: empCode, ...form,
          revision: { ...revision, effective_from: revision.effective_from || new Date().toISOString().slice(0, 10) },
          extra_components: [
            ...customComponents.map(c => ({ key: c.key, label: c.label, type: c.kind === 'deduction' ? 'deduction' : c.kind === 'adjustment' ? 'adjustment' : 'earning', amount: num(form.extra?.[c.key]) })).filter(x => x.amount > 0),
            ...(form.orphans || []),
          ],
        }),
      });
      if (!res.ok) throw new Error((await res.json()).detail);
      setShowModal(false);
      fetchStructures();
    } catch (e) { alert(e.message); }
  };

  const selectedEmployee = employees.find(e => e.emp_code === selectedEmp?.emp_code);

  return (
    <div className="pr-page">
      <style>{pgStyles}</style>
      <div className="pr-header">
        <div>
          <h2 className="pr-title">Salary Structures</h2>
          <p className="pr-subtitle">Manage employee salary components and structures</p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="pr-btn pr-btn-secondary" onClick={() => { setSplitForm(components); setShowPercentModal(true); }}>⚙️ Configure Split %</button>
          <button className="pr-btn pr-btn-primary" onClick={openCreate}>+ New Structure</button>
        </div>
      </div>

      <div className="pr-card">
        <div className="pr-toolbar">
          <input className="pr-search" placeholder="Search employee..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        {loading ? (
          <div className="pr-loading">Loading...</div>
        ) : structures.length === 0 ? (
          <div className="pr-empty">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            <p>No salary structures found. Create a new one to get started.</p>
          </div>
        ) : (
          <div className="pr-table-wrap">
            <table className="pr-table">
              <thead>
                <tr>
                  <th style={{ width: 40 }}>#</th>
                  <th>Employee</th>
                  <th>Designation</th>
                  <th>Basic Pay</th>
                  <th>HRA</th>
                  <th>Conveyance</th>
                  <th>Food Vouchers</th>
                  {listColumns.map(c => <th key={c.key}>{c.label}</th>)}
                  <th>Medical Ins.</th>
                  <th>Other Ded.</th>
                  <th>Incentives</th>
                  <th>EL Encash</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageItems.map((ss, idx) => (
                  <tr key={ss.id}>
                    <td style={{ color: '#94a3b8', fontSize: 13 }}>{(page - 1) * pageSize + idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>{ss.full_name || ss.employee_name} <span style={{ color: '#94a3b8', fontSize: 12 }}>({ss.emp_code})</span></td>
                    <td>{ss.designation || '—'}</td>
                    <td>{formatNum(ss.basic_pay)}</td>
                    <td>{formatNum(ss.hra)}</td>
                    <td>{formatNum(ss.conveyance_allowance)}</td>
                    <td>{formatNum(ss.food_vouchers)}</td>
                    {listColumns.map(c => <td key={c.key}>{formatNum(customAmount(ss, c.key))}</td>)}
                    <td>{formatNum(ss.medical_insurance)}</td>
                    <td>{formatNum(ss.other_deductions)}</td>
                    <td>{formatNum(ss.incentives)}</td>
                    <td>{formatNum(ss.el_encashment)}{Number(ss.el_encashment) > 0 && <div style={{ fontSize: 11, color: '#94a3b8' }}>{ss.el_frequency_name || 'Company default'}</div>}</td>
                    <td>
                      <button className="pr-action-btn" onClick={() => openEdit(ss)}>✏️</button>
                      <a className="pr-action-btn" href={`/payroll/revisions?emp=${encodeURIComponent(ss.emp_code)}`} title="Salary history" style={{ textDecoration: 'none' }}>🕘</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination page={page} totalItems={structures.length} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={n => { setPageSize(n); setPage(1); }} itemLabel="structures" />
          </div>
        )}
      </div>

      {showModal && (
        <div className="pr-modal-overlay" onClick={() => setShowModal(false)}>
          <div className="pr-modal pr-modal-wide" onClick={e => e.stopPropagation()}>
            <div className="pr-modal-header">
              <h3>{selectedEmp?.emp_code ? 'Edit Salary Structure' : 'New Salary Structure'}</h3>
              <button className="pr-modal-close" onClick={() => setShowModal(false)}>✕</button>
            </div>
            <div className="pr-modal-body">
              {!selectedEmp?.emp_code ? (
                <div className="pr-field">
                  <label className="pr-label">Select Employee</label>
                  <input className="pr-input" placeholder="Search employee..." value={empSearch} onChange={e => setEmpSearch(e.target.value)} />
                  <div className="pr-emp-list">
                    {employees.filter(e => !empSearch || e.full_name.toLowerCase().includes(empSearch.toLowerCase()) || e.emp_code.toLowerCase().includes(empSearch.toLowerCase())).map(emp => (
                      <div key={emp.emp_code} className={`pr-emp-item ${selectedEmp?.emp_code === emp.emp_code ? 'selected' : ''} ${emp.salary_structure_id ? 'has-ss' : ''}`} onClick={() => setSelectedEmp(emp)}>
                        <div>
                          <div className="pr-emp-name">{emp.full_name} <span style={{ color: '#94a3b8', fontSize: 12 }}>({emp.emp_code})</span></div>
                          <div className="pr-emp-desig">{emp.designation || '—'} {emp.salary_structure_id ? '· Has existing structure' : ''}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="pr-field">
                  <label className="pr-label">Employee</label>
                  <div className="pr-selected-emp">
                    <div>
                      <strong>{selectedEmployee?.full_name}</strong>
                      <span style={{ color: '#94a3b8', fontSize: 13, marginLeft: 8 }}>({selectedEmp.emp_code})</span>
                      <div style={{ color: '#64748b', fontSize: 13 }}>{selectedEmployee?.designation || ''}</div>
                    </div>
                    <button className="pr-action-btn" onClick={() => setSelectedEmp(null)}>✕</button>
                  </div>
                </div>
              )}
              <div className="pr-field">
                <label className="pr-label">EL Encashment paid</label>
                <select className="pr-input" value={form.el_frequency_id || ''} onChange={e => setForm({ ...form, el_frequency_id: e.target.value })}>
                  <option value="">Company default (Payslip Settings)</option>
                  {elFrequencies.filter(f => f.is_active || String(f.id) === String(form.el_frequency_id)).map(f => <option key={f.id} value={f.id}>{f.name}{f.months > 1 ? ` (every ${f.months} months)` : ''}</option>)}
                </select>
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>The EL amount below is per month. With Quarterly, Half Yearly or Yearly it is paid together on the payslip of the last month of the period (March/June/September/December, June/December, December).</div>
              </div>
              {statRules.length > 0 && (
                <div className="pr-field">
                  <label className="pr-label">Statutory deductions for this employee</label>
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    {statRules.map(r => (
                      <label key={r.code} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                        <input type="checkbox" checked={!(form.statutory_off || []).includes(r.code)} onChange={e => setForm({ ...form, statutory_off: e.target.checked ? (form.statutory_off || []).filter(c => c !== r.code) : [...(form.statutory_off || []), r.code] })} /> Deduct {r.name}
                      </label>
                    ))}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>Untick a deduction to leave this employee out of it.</div>
                </div>
              )}
              <div className="pr-ctc-box">
                <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div className="pr-field" style={{ flex: '1 1 160px', marginBottom: 0 }}>
                    <label className="pr-label">Salary</label>
                    <input className="pr-input" type="number" step="0.01" placeholder="e.g. 30000" value={form.ctc} onChange={e => setForm({ ...form, ctc: e.target.value })} />
                  </div>
                  <div className="pr-field" style={{ flex: '0 0 140px', marginBottom: 0 }}>
                    <label className="pr-label">Salary Period</label>
                    <select className="pr-input" value={form.ctc_period} onChange={e => setForm({ ...form, ctc_period: e.target.value })}>
                      <option value="monthly">Monthly</option>
                      <option value="annual">Annual</option>
                    </select>
                  </div>
                  <button type="button" className="pr-btn pr-btn-secondary" onClick={applySplit} disabled={!form.ctc}>
                    Apply {components.filter(c => num(c.percent) > 0).map(c => fmtPct(c.percent)).join('% / ')}% Split
                  </button>
                </div>
                <p style={{ margin: '8px 0 0', fontSize: 12, color: '#94a3b8' }}>
                  Fills {components.filter(c => num(c.percent) > 0).map(c => `${c.label} (${fmtPct(c.percent)}%)`).join(', ')} of the monthly salary. Anything without a % stays as you type it.
                </p>
              </div>
              <div className="pr-panels">
                {KIND_PANELS.map(panel => {
                  const cols = components.filter(c => c.kind === panel.kind);
                  const orph = (form.orphans || []).filter(o => (o.type === 'deduction' ? 'deduction' : o.type === 'adjustment' ? 'adjustment' : 'earning') === panel.kind);
                  return (
                    <div className="pr-panel" key={panel.kind}>
                      <div className="pr-panel-h" style={{ color: panel.color }}>{panel.title}</div>
                      {cols.map(c => (
                        <div key={c.key} className="pr-field">
                          <label className="pr-label">{c.label}</label>
                          <input className="pr-input" type="number" step="0.01"
                            value={c.builtin ? form[c.key] : (form.extra?.[c.key] ?? 0)}
                            onChange={e => (c.builtin
                              ? setForm({ ...form, [c.key]: parseFloat(e.target.value) || 0 })
                              : setForm({ ...form, extra: { ...form.extra, [c.key]: parseFloat(e.target.value) || 0 } }))} />
                        </div>
                      ))}
                      {orph.map(o => (
                        <div key={o.key} className="pr-field" title="This column was removed from the split, but this employee still has an amount in it.">
                          <label className="pr-label">{o.label} <span style={{ color: '#94a3b8', fontWeight: 400 }}>(removed column)</span></label>
                          <input className="pr-input" type="number" step="0.01" value={o.amount}
                            onChange={e => setForm({ ...form, orphans: form.orphans.map(x => (x.key === o.key ? { ...x, amount: parseFloat(e.target.value) || 0 } : x)) })} />
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
            {structures.some(s => s.emp_code === selectedEmp?.emp_code) && (
              <div style={{ padding: '10px 24px', borderTop: '1.5px solid #e2e8f0', background: '#fffbeb', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 150px' }}><label className="pr-label">Change applies from</label><input className="pr-input" type="date" value={revision.effective_from} onChange={e => setRevision({ ...revision, effective_from: e.target.value })} /></div>
                <div style={{ flex: '1 1 140px' }}><label className="pr-label">Reason</label>
                  <select className="pr-input" value={revision.reason} onChange={e => setRevision({ ...revision, reason: e.target.value })}>{['Appraisal', 'Promotion', 'Correction', 'Other'].map(r => <option key={r} value={r}>{r}</option>)}</select></div>
                <div style={{ flex: '2 1 200px' }}><label className="pr-label">Note (optional)</label><input className="pr-input" maxLength={300} value={revision.note} onChange={e => setRevision({ ...revision, note: e.target.value })} placeholder="e.g. yearly appraisal 2026" /></div>
                <div style={{ flexBasis: '100%', fontSize: 12, color: '#92400e' }}>If the pay changes, it is kept in the salary history from this date. Months before it are still worked out with the old structure. Leave the date empty for today.</div>
              </div>
            )}
            <div className="pr-modal-footer">
              <button className="pr-btn pr-btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
              <button className="pr-btn pr-btn-primary" onClick={handleSave}>Save Structure</button>
            </div>
          </div>
        </div>
      )}

      {showPercentModal && (
        <div className="pr-modal-overlay" onClick={() => setShowPercentModal(false)}>
          <div className="pr-modal pr-modal-wide" onClick={e => e.stopPropagation()}>
            <div className="pr-modal-header">
              <h3>Configure Salary Split</h3>
              <button className="pr-modal-close" onClick={() => setShowPercentModal(false)}>✕</button>
            </div>
            <div className="pr-modal-body">
              <p style={{ margin: '0 0 12px', fontSize: 12.5, color: '#64748b' }}>
                The same columns as in <b>New Structure</b>. The % is the share of the monthly salary filled in when you press <b>Apply Split</b>. Add your own columns, as an earning or a deduction; they then appear in New Structure too. The earnings can total at most 100%. Deductions and additions are optional - leave them at 0 to keep typing them by hand.
              </p>
              <div className="pr-panels">
                {KIND_PANELS.map(panel => {
                  const cols = splitForm.filter(c => c.kind === panel.kind);
                  return (
                    <div className="pr-panel" key={panel.kind}>
                      <div className="pr-panel-h" style={{ color: panel.color }}>{panel.title}</div>
                      {cols.map(c => (
                        <div key={c.key} className="pr-split-row">
                          {c.builtin
                            ? <span className="pr-split-name">{c.label}</span>
                            : <input className="pr-input" placeholder="Column name" maxLength={40} value={c.label} onChange={e => setSplitRow(c.key, { label: e.target.value })} />}
                          <div style={{ position: 'relative' }}>
                            <input className="pr-input" type="number" step="0.01" min="0" max="100" style={{ paddingRight: 24 }} value={c.percent} onChange={e => setSplitRow(c.key, { percent: e.target.value })} />
                            <span className="pr-pct">%</span>
                          </div>
                          {c.builtin
                            ? <span />
                            : <button className="pr-action-btn" title="Remove this column" onClick={() => removeSplitColumn(c.key)}>✕</button>}
                        </div>
                      ))}
                      <button className="pr-btn pr-btn-secondary" style={{ padding: '6px 12px', fontSize: '.78rem', marginTop: 6 }} onClick={() => addSplitColumn(panel.kind)}>
                        + Add {panel.kind === 'earning' ? 'earning' : panel.kind === 'deduction' ? 'deduction' : 'other addition'} column
                      </button>
                      {panel.kind === 'earning' && (
                        <div style={{ marginTop: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 700, color: splitTotal > 100.0001 ? '#dc2626' : '#0f172a', marginBottom: 5 }}>
                            <span>Total</span>
                            <span>{fmtPct(splitTotal)}% {splitTotal > 100.0001 ? '- over 100%' : `· ${fmtPct(100 - splitTotal)}% left`}</span>
                          </div>
                          <div style={{ height: 7, background: '#f1f5f9', borderRadius: 7, overflow: 'hidden' }}>
                            <div style={{ width: Math.min(100, splitTotal) + '%', height: '100%', background: splitTotal > 100.0001 ? '#ef4444' : 'var(--brand)', transition: 'width .2s' }} />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <p style={{ margin: '10px 0 0', fontSize: 11.5, color: '#94a3b8' }}>
                Removing a column here does not change salary structures already saved: employees keep the amounts they already have.
              </p>
            </div>
            <div className="pr-modal-footer">
              <button className="pr-btn pr-btn-secondary" onClick={() => setShowPercentModal(false)}>Cancel</button>
              <button className="pr-btn pr-btn-primary" onClick={saveSplit} disabled={splitTotal > 100.0001}>Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function customList(ss) {
  try { const a = JSON.parse(ss.extra_components || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}
const customAmount = (ss, key) => customList(ss).filter(x => x.key === key).reduce((t, x) => t + (parseFloat(x.amount) || 0), 0);

function formatNum(v) {
  const n = parseFloat(v) || 0;
  return currencySymbol() + ' ' + n.toLocaleString(appLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const pgStyles = `
.pr-page { padding: 0; }
.pr-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px; }
.pr-title { margin: 0; font-family: 'Outfit', sans-serif; font-size: 1.25rem; font-weight: 700; color: #0f172a; }
.pr-subtitle { margin: 4px 0 0; font-size: .88rem; color: #64748b; }
.pr-card { background: #fff; border-radius: 16px; border: 1.5px solid #e2e8f0; overflow: hidden; }
.pr-toolbar { padding: 16px 20px; border-bottom: 1.5px solid #e2e8f0; }
.pr-search { width: 300px; max-width: 100%; padding: 9px 14px; border: 1.5px solid #e2e8f0; border-radius: 10px; font-size: .88rem; outline: none; font-family: 'Inter', sans-serif; }
.pr-search:focus { border-color: var(--brand); box-shadow: 0 0 0 3px rgba(var(--brand-rgb),.15); }
.pr-loading { padding: 40px; text-align: center; color: #94a3b8; }
.pr-empty { padding: 48px 20px; text-align: center; color: #94a3b8; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.pr-empty p { margin: 0; font-size: .9rem; }
.pr-table-wrap { overflow-x: auto; }
.pr-table { width: 100%; border-collapse: collapse; font-size: .85rem; }
.pr-table th { padding: 12px 14px; text-align: left; font-weight: 600; color: #64748b; background: #f8fafc; border-bottom: 1.5px solid #e2e8f0; white-space: nowrap; font-size: .78rem; text-transform: uppercase; letter-spacing: .03em; }
.pr-table td { padding: 12px 14px; border-bottom: 1px solid #f1f5f9; color: #1e293b; white-space: nowrap; }
.pr-table tbody tr:hover { background: #f8fafc; }
.pr-action-btn { background: none; border: none; cursor: pointer; padding: 4px 8px; border-radius: 6px; font-size: 14px; }
.pr-action-btn:hover { background: #f1f5f9; }
.pr-btn { padding: 10px 22px; border-radius: 10px; font-size: .88rem; font-weight: 600; cursor: pointer; transition: all .2s; font-family: 'Outfit', sans-serif; border: none; display: inline-flex; align-items: center; gap: 6px; }
.pr-btn-primary { background: linear-gradient(135deg,var(--brand),var(--brand-mid)); color: #fff; }
.pr-btn-primary:hover { box-shadow: 0 4px 14px rgba(var(--brand-rgb),.35); transform: translateY(-1px); }
.pr-btn-secondary { background: #fff; color: #475569; border: 1.5px solid #e2e8f0; }
.pr-btn-secondary:hover { background: #f1f5f9; }
.pr-modal-wide { width: min(1080px, 96vw) !important; max-width: 96vw !important; }
.pr-panels { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 12px; }
.pr-panel { border: 1.5px solid #e8ecf3; border-radius: 14px; padding: 12px 14px 8px; background: #fcfcfe; }
.pr-panel-h { font-size: .7rem; font-weight: 700; text-transform: uppercase; letter-spacing: .7px; margin-bottom: 10px; }
.pr-panel .pr-field { margin-bottom: 10px; }
.pr-panel .pr-input { padding: 7px 10px; }
.pr-split-row { display: grid; grid-template-columns: 1fr 92px 30px; gap: 8px; align-items: center; margin-bottom: 8px; }
.pr-split-name { font-size: .86rem; font-weight: 600; color: #1e293b; }
.pr-pct { position: absolute; right: 9px; top: 50%; transform: translateY(-50%); color: #94a3b8; font-size: 12px; }
@media (max-width: 960px) { .pr-panels { grid-template-columns: 1fr; } }
.pr-modal-overlay { position: fixed; inset: 0; background: rgba(15,23,42,.45); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; z-index: 1000; }
.pr-modal { background: #fff; border-radius: 16px; width: 700px; max-width: 94vw; max-height: 90vh; overflow-y: auto; box-shadow: 0 25px 80px rgba(15,23,42,.25); }
.pr-modal-header { display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; border-bottom: 1.5px solid #e2e8f0; }
.pr-modal-header h3 { margin: 0; font-family: 'Outfit', sans-serif; font-size: 1.1rem; font-weight: 700; color: #1e293b; }
.pr-modal-close { background: none; border: none; font-size: 18px; cursor: pointer; color: #94a3b8; padding: 4px 8px; border-radius: 6px; }
.pr-modal-close:hover { background: #f1f5f9; color: #475569; }
.pr-modal-body { padding: 20px 24px; }
.pr-modal-footer { display: flex; justify-content: flex-end; gap: 10px; padding: 16px 24px; border-top: 1.5px solid #e2e8f0; background: #f8fafc; }
.pr-field { margin-bottom: 14px; }
.pr-ctc-box { background: #f8fafc; border: 1.5px dashed #cbd5e1; border-radius: 10px; padding: 14px; margin-bottom: 16px; }
.pr-label { display: block; font-size: .82rem; font-weight: 600; color: #334155; margin-bottom: 6px; }
.pr-input { width: 100%; padding: 9px 12px; border: 1.5px solid #e2e8f0; border-radius: 8px; font-size: .88rem; outline: none; font-family: 'Inter', sans-serif; box-sizing: border-box; }
.pr-input:focus { border-color: var(--brand); box-shadow: 0 0 0 3px rgba(var(--brand-rgb),.15); }
.pr-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 8px; }
.pr-emp-list { max-height: 200px; overflow-y: auto; border: 1.5px solid #e2e8f0; border-radius: 8px; margin-top: 4px; }
.pr-emp-item { padding: 10px 14px; cursor: pointer; border-bottom: 1px solid #f1f5f9; }
.pr-emp-item:hover { background: #f8fafc; }
.pr-emp-item.selected { background: var(--brand-soft); }
.pr-emp-item.has-ss { opacity: .7; }
.pr-emp-name { font-size: .88rem; font-weight: 500; color: #0f172a; }
.pr-emp-desig { font-size: .78rem; color: #94a3b8; margin-top: 2px; }
.pr-selected-emp { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; background: #f8fafc; border: 1.5px solid #e2e8f0; border-radius: 10px; }
`;

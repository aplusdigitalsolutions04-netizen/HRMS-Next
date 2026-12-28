import React, { useState, useEffect, useCallback } from 'react';
import Swal from 'sweetalert2';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const pjson = () => ({ ...auth(), 'Content-Type': 'application/json' });

const card = { background: '#fff', border: '1px solid var(--brand-soft-2)', borderRadius: 12, padding: '16px 18px', marginBottom: 14 };
const h3 = { margin: '0 0 3px', fontSize: '1rem', fontWeight: 700, color: '#0f172a' };
const sub = { margin: '0 0 10px', fontSize: '.82rem', color: '#64748b', lineHeight: 1.5 };
const inp = { height: 34, padding: '0 10px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: '.86rem', background: '#fff', color: '#0f172a', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box', width: '100%' };

function Switch({ on, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      style={{ width: 40, height: 22, borderRadius: 13, border: 'none', cursor: disabled ? 'default' : 'pointer', position: 'relative', background: on ? 'var(--brand)' : '#cbd5e1', transition: 'background .15s', flexShrink: 0 }}>
      <span style={{ position: 'absolute', top: 3, left: on ? 21 : 3, width: 16, height: 16, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
    </button>
  );
}

const MULTI = ['custom_earnings', 'custom_adjustments'];   // lines that stand for several lines of the salary structure: their name is not editable

// Masters > Payslip Layout: which lines the payslip shows, in what order and under what name. A new line can be linked to any column of the Salary Sheet.
export default function PayslipLayout() {
  const [d, setD] = useState(null);
  const [lines, setLines] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [add, setAdd] = useState({ field: '', label: '', section: 'adjustments', kind: 'amount' });

  const load = useCallback(() => {
    fetch(`${API}/settings/payslip-layout`, { headers: auth() }).then(r => r.json()).then(j => {
      if (!j.layout) { setErr(j.detail || 'Could not load the payslip layout.'); return; }
      setD(j); setLines(j.layout); setDirty(false); setErr('');
    }).catch(() => setErr('Could not load the payslip layout.'));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (err) return <div style={{ padding: 20, color: '#b91c1c' }}>{err}</div>;
  if (!d) return <div style={{ padding: 20, color: '#94a3b8' }}>Loading...</div>;
  const canEdit = d.can_edit;

  const change = (fn) => { setLines(fn); setDirty(true); };
  const patch = (id, o) => change(ls => ls.map(l => (l.id === id ? { ...l, ...o } : l)));
  // move a line up or down among the lines of its own part
  const move = (id, dir) => change(ls => {
    const i = ls.findIndex(l => l.id === id); if (i < 0) return ls;
    const sec = ls[i].section; let j = i + dir;
    while (j >= 0 && j < ls.length && ls[j].section !== sec) j += dir;
    if (j < 0 || j >= ls.length) return ls;
    const a = [...ls]; [a[i], a[j]] = [a[j], a[i]]; return a;
  });
  const remove = (id) => change(ls => ls.filter(l => l.id !== id));

  const fieldInfo = (f) => d.sheet_fields.find(x => x.field === f);
  const pickField = (f) => { const x = fieldInfo(f); setAdd(a => ({ ...a, field: f, label: x ? x.label : '', section: x ? x.section : a.section, kind: x ? x.kind : a.kind })); };
  const addLine = () => {
    if (!add.field) { Swal.fire({ icon: 'info', title: 'Pick a column', text: 'Choose the Salary Sheet column to link.' }); return; }
    const id = `sheet:${add.field}:${Date.now().toString(36)}`;
    change(ls => [...ls, { id, source: `sheet:${add.field}`, section: add.section, label: (add.label || '').trim() || (fieldInfo(add.field) || {}).label, show: true, hideZero: false, kind: add.kind }]);
    setAdd({ field: '', label: '', section: add.section, kind: 'amount' });
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API}/settings/payslip-layout`, { method: 'PUT', headers: pjson(), body: JSON.stringify({ layout: lines }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.detail || 'Could not save');
      Swal.fire({ icon: 'success', title: 'Saved', text: 'New payslips, and the payslips that are opened or mailed from now on, use this layout.', timer: 3000, showConfirmButton: false });
      load();
    } catch (e) { Swal.fire({ icon: 'error', title: 'Not saved', text: e.message }); }
    finally { setSaving(false); }
  };
  const reset = async () => {
    const x = await Swal.fire({ icon: 'question', title: 'Back to the standard payslip?', text: 'Every line goes back to its standard name, place and state. Lines you linked are removed.', showCancelButton: true, confirmButtonText: 'Yes, reset', confirmButtonColor: 'var(--brand)' });
    if (!x.isConfirmed) return;
    const res = await fetch(`${API}/settings/payslip-layout`, { method: 'POST', headers: pjson(), body: JSON.stringify({ action: 'reset' }) });
    if (res.ok) { Swal.fire({ icon: 'success', title: 'Done', timer: 1500, showConfirmButton: false }); load(); }
  };
  // a payslip of the first employee of the sheet, with the layout as it is saved
  const preview = async () => {
    const w = window.open('', '_blank');
    try {
      const n = new Date(), m = n.getMonth() + 1, y = n.getFullYear();
      const sh = await (await fetch(`${API}/payroll/salary-sheet?month=${m}&year=${y}`, { headers: auth() })).json();
      const first = (sh.rows || [])[0];
      if (!first) throw new Error('No employee has a salary structure to show a payslip for.');
      const res = await fetch(`${API}/payroll/salary-sheet/slip?emp_code=${encodeURIComponent(first.emp_code)}&month=${m}&year=${y}`, { headers: auth() });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Could not make the payslip');
      const url = URL.createObjectURL(await res.blob());
      if (w) w.location.href = url; else window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    } catch (e) { if (w) w.close(); Swal.fire({ icon: 'error', title: 'Preview', text: e.message }); }
  };

  const secLines = (key) => lines.filter(l => l.section === key);
  const arrow = { width: 26, height: 26, border: '1px solid #e2e8f0', borderRadius: 6, background: 'transparent', cursor: 'pointer', color: '#64748b', fontSize: 12, padding: 0 };

  return (
    <div>
      <style>{`
        html[data-theme="dark"] .pl-card { background:var(--d-surface) !important; border-color:var(--d-line) !important; }
        html[data-theme="dark"] .pl-card h3 { color:var(--d-ink) !important; }
        html[data-theme="dark"] .pl-card input[type=text], html[data-theme="dark"] .pl-card select { background:var(--d-surface-2) !important; border-color:var(--d-line) !important; color:var(--d-ink) !important; }
        html[data-theme="dark"] .pl-row { border-bottom-color:var(--d-line) !important; }
        html[data-theme="dark"] .pl-arrow { border-color:var(--d-line) !important; color:var(--d-ink-2) !important; }
        .pl-row { display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid #f4f6fa; flex-wrap:wrap; } .pl-row:last-child { border-bottom:none; }
      `}</style>
      <div className="ph">
        <div>
          <h1>Payslip Layout</h1>
          <p>Which lines the payslip shows, in what order and under what name. A new line can be linked to any column of the Salary Sheet.</p>
        </div>
        <div className="ph-actions" style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn-o" onClick={preview} style={{ height: 38 }} title="A payslip of the first employee, with the layout as it is saved">Preview</button>
          {canEdit && <button type="button" className="btn-o" onClick={reset} style={{ height: 38 }}>Reset to standard</button>}
          {canEdit && <button type="button" className="btn-p" onClick={save} disabled={saving || !dirty} style={{ height: 38, padding: '0 20px' }}>{saving ? 'Saving...' : dirty ? 'Save' : 'Saved'}</button>}
        </div>
      </div>

      {d.sections.map(sec => (
        <div key={sec.key} className="pl-card" style={card}>
          <h3 style={h3}>{sec.title}</h3>
          <p style={sub}>{sec.key === 'info' ? 'Shown in two columns under the title of the payslip.' : sec.key === 'deductions' ? 'The Total of the deductions is printed below by itself, so do not also show the Total Deductions line unless the lines above are hidden. "Other Deductions" is everything taken off except the insurance; if you show "Others" and "Statutory and other deductions" instead, hide it, or the same money is listed twice.' : 'The Total of this part is printed below it by itself.'}</p>
          {secLines(sec.key).length === 0 && <div style={{ color: '#94a3b8', fontSize: '.84rem', padding: '6px 0' }}>No line here.</div>}
          {secLines(sec.key).map(l => {
            const multi = MULTI.includes(l.source), linked = l.source.startsWith('sheet:'), builtin = !linked;
            return (
              <div key={l.id} className="pl-row" style={{ opacity: l.show ? 1 : 0.55 }}>
                <span style={{ display: 'inline-flex', gap: 4 }}>
                  <button type="button" className="pl-arrow" style={arrow} disabled={!canEdit} onClick={() => move(l.id, -1)} aria-label="Move up">&uarr;</button>
                  <button type="button" className="pl-arrow" style={arrow} disabled={!canEdit} onClick={() => move(l.id, 1)} aria-label="Move down">&darr;</button>
                </span>
                <Switch on={l.show} onChange={v => patch(l.id, { show: v })} label={`Show ${l.label}`} disabled={!canEdit} />
                <div style={{ flex: '1 1 220px', minWidth: 180 }}>
                  {multi ? <div style={{ fontSize: '.86rem', color: '#475569' }}>{l.label}</div>
                    : <input type="text" style={inp} value={l.label} maxLength={60} disabled={!canEdit} onChange={e => patch(l.id, { label: e.target.value })} />}
                </div>
                <span style={{ fontSize: '.74rem', color: '#94a3b8', minWidth: 120 }}>{linked ? `Salary Sheet: ${(fieldInfo(l.source.slice(6)) || {}).label || l.source.slice(6)}` : builtin ? 'Standard line' : ''}</span>
                {!multi && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '.78rem', color: '#64748b', whiteSpace: 'nowrap' }}>
                    <input type="checkbox" checked={!!l.hideZero} disabled={!canEdit} onChange={e => patch(l.id, { hideZero: e.target.checked })} /> only when above 0
                  </label>
                )}
                {linked && canEdit && <button type="button" className="btn-o" style={{ height: 28, padding: '0 10px', fontSize: 12, color: '#dc2626' }} onClick={() => remove(l.id)}>Remove</button>}
              </div>
            );
          })}
        </div>
      ))}

      {canEdit && (
        <div className="pl-card" style={card}>
          <h3 style={h3}>Add a line</h3>
          <p style={sub}>Link a new line to a column of the Salary Sheet. Its value for each employee comes from that column of the month, so nothing has to be typed.</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 10, alignItems: 'end' }}>
            <div><label style={{ fontSize: '.72rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>Salary Sheet column</label>
              <select style={inp} value={add.field} onChange={e => pickField(e.target.value)}>
                <option value="">Choose...</option>
                {d.sheet_fields.map(f => <option key={f.field} value={f.field}>{f.label}</option>)}
              </select></div>
            <div><label style={{ fontSize: '.72rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>Name on the payslip</label>
              <input type="text" style={inp} maxLength={60} value={add.label} onChange={e => setAdd(a => ({ ...a, label: e.target.value }))} /></div>
            <div><label style={{ fontSize: '.72rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>Where</label>
              <select style={inp} value={add.section} onChange={e => setAdd(a => ({ ...a, section: e.target.value }))}>
                {d.sections.map(s => <option key={s.key} value={s.key}>{s.title}</option>)}
              </select></div>
            <div><label style={{ fontSize: '.72rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>Shown as</label>
              <select style={inp} value={add.kind} onChange={e => setAdd(a => ({ ...a, kind: e.target.value }))}>
                <option value="amount">An amount (1,234.00)</option><option value="number">A number of days (2.5)</option>
              </select></div>
            <button type="button" className="btn-p" onClick={addLine} style={{ height: 34, padding: '0 18px' }}>Add to the payslip</button>
          </div>
        </div>
      )}
    </div>
  );
}

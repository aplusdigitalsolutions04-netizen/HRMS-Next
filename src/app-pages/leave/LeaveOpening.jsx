import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Swal from 'sweetalert2';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Masters > Leave Year & Opening Balance. HR sets the month the leave year starts in, and for every employee what was already used or carried in before
// the portal was started (the portal is often started in the middle of a year): Casual Leave taken so far this year, and the Earned Leave balance.
// The Salary Sheet, the payslip and the employee's Casual Leave count start from these numbers.
export default function LeaveOpening() {
  const [d, setD] = useState(null);
  const [fy, setFy] = useState(0);
  const [start, setStart] = useState(1);
  const [rows, setRows] = useState({});     // emp_code -> { cl_used, el_balance, note } as typed
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback((year) => {
    fetch(`${API}/settings/leave-opening${year ? `?fy=${year}` : ''}`, { headers: auth() }).then(r => r.json()).then(j => {
      if (!j.employees) { setErr(j.detail || 'Could not load'); return; }
      setErr(''); setD(j); setFy(j.fy); setStart(j.start_month);
      const m = {}; j.employees.forEach(e => { m[e.emp_code] = { cl_used: e.cl_used || '', el_balance: e.el_balance || '', note: e.note || '' }; });
      setRows(m);
    }).catch(() => setErr('Could not load'));
  }, []);
  useEffect(() => { load(); }, [load]);

  const set = (code, k, v) => setRows(r => ({ ...r, [code]: { ...r[code], [k]: v } }));
  const canEdit = !!(d && d.can_edit);
  const list = useMemo(() => (d ? d.employees.filter(e => !q.trim() || `${e.full_name} ${e.emp_code}`.toLowerCase().includes(q.trim().toLowerCase())) : []), [d, q]);
  const filled = useMemo(() => Object.values(rows).filter(r => Number(r.cl_used) > 0 || Number(r.el_balance) > 0).length, [rows]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API}/settings/leave-opening`, { method: 'PUT', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ start_month: start, fy, rows: Object.entries(rows).map(([emp_code, r]) => ({ emp_code, ...r })) }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.detail || 'Could not save');
      Swal.fire({ icon: 'success', title: 'Saved', timer: 1400, showConfirmButton: false });
      load(fy);
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); }
    finally { setSaving(false); }
  };

  if (err) return <div style={{ padding: 30, textAlign: 'center', color: '#b91c1c' }}>{err}</div>;
  if (!d) return <div style={{ padding: 30, textAlign: 'center', color: '#94a3b8' }}>Loading...</div>;
  const yrLabel = (y) => (d.years.find(x => x.fy === y) || {}).label || y;

  return (
    <div>
      <style>{`
        .lo-card { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; padding:16px 18px; margin-bottom:14px; }
        .lo-card h3 { margin:0 0 3px; font-size:1rem; font-weight:700; color:#0f172a; } .lo-card p { margin:0 0 12px; font-size:.82rem; color:#64748b; line-height:1.5; }
        .lo-in { height:34px; padding:0 9px; border:1px solid #e2e8f0; border-radius:8px; font-size:.86rem; background:#fff; color:#0f172a; font-family:inherit; box-sizing:border-box; }
        .lo-t { width:100%; border-collapse:collapse; } .lo-t th { text-align:left; background:#f8fafc; color:#64748b; font-size:.68rem; text-transform:uppercase; letter-spacing:.4px; padding:9px 12px; border-bottom:1px solid var(--brand-soft-2); white-space:nowrap; }
        .lo-t td { padding:7px 12px; font-size:.84rem; border-bottom:1px solid var(--brand-tint); color:#334155; vertical-align:middle; } .lo-t td small { display:block; color:#94a3b8; font-size:.7rem; }
        .lo-n { width:84px; } .lo-note { width:100%; min-width:160px; }
        html[data-theme="dark"] .lo-card { background:var(--d-surface); border-color:var(--d-line); } html[data-theme="dark"] .lo-card h3 { color:var(--d-ink); }
        html[data-theme="dark"] .lo-in { background:var(--d-surface-2); border-color:var(--d-line); color:var(--d-ink); }
        html[data-theme="dark"] .lo-t th { background:var(--d-surface-2); border-color:var(--d-line); } html[data-theme="dark"] .lo-t td { border-color:var(--d-line); color:var(--d-ink-2, #cbd5e1); }
      `}</style>
      <div className="ph">
        <div>
          <h1>Leave Year &amp; Opening Balance</h1>
          <p>The month the leave year starts in, and what each employee had already used or carried in before the portal was started.</p>
        </div>
        {canEdit && <button type="button" className="btn-p" onClick={save} disabled={saving} style={{ height: 38, padding: '0 20px' }}>{saving ? 'Saving...' : 'Save'}</button>}
      </div>

      <div className="lo-card">
        <h3>Leave year</h3>
        <p>Casual Leave&apos;s yearly limit and its carry-forward run from the first month of the leave year. Choose January for a calendar year, or April for an April to March financial year.</p>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <label style={{ display: 'block', fontSize: '.74rem', fontWeight: 700, color: '#475569', marginBottom: 4, textTransform: 'uppercase' }}>Leave year starts in</label>
            <select className="lo-in" disabled={!canEdit} value={start} onChange={e => setStart(Number(e.target.value))}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
          </div>
          <div style={{ fontSize: '.84rem', color: '#475569' }}>Today falls in the year <b>{yrLabel(d.current_fy)}</b>.</div>
        </div>
        {Number(start) !== d.start_month && <div style={{ marginTop: 10, fontSize: '.8rem', color: '#b45309' }}>Press Save to apply the new start month. Casual Leave left and used will be counted again from it.</div>}
      </div>

      <div className="lo-card">
        <h3>Opening balance</h3>
        <p>
          For the year <b>{yrLabel(fy)}</b>. <b>Casual Leave already taken</b> is added to what the employee has used this year, so the Casual Leave left is reduced by it.
          <b> Earned Leave balance</b> is the Earned Leave the employee already had before the portal; it is added to the EL Balance on the Salary Sheet.
          Leave the boxes empty (or 0) for an employee who has nothing to carry in.
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
          <select className="lo-in" value={fy} onChange={e => load(Number(e.target.value))} aria-label="Leave year">
            {d.years.map(y => <option key={y.fy} value={y.fy}>{y.label}</option>)}
          </select>
          <input className="lo-in" style={{ minWidth: 220 }} placeholder="Search by name or code..." value={q} onChange={e => setQ(e.target.value)} />
          <span style={{ fontSize: '.8rem', color: '#64748b' }}>{filled} employee{filled === 1 ? '' : 's'} with an opening balance</span>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="lo-t">
            <thead><tr><th style={{ width: 40 }}>#</th><th>Employee</th><th>Joined</th><th>Casual Leave taken</th><th>Earned Leave balance</th><th>Note</th></tr></thead>
            <tbody>
              {list.length === 0 ? <tr><td colSpan="6" style={{ textAlign: 'center', padding: 24, color: '#94a3b8' }}>No employees.</td></tr> : list.map((e, i) => {
                const r = rows[e.emp_code] || {};
                return (
                  <tr key={e.emp_code}>
                    <td style={{ color: '#94a3b8' }}>{i + 1}</td>
                    <td style={{ fontWeight: 600 }}>{e.full_name}<small>{e.emp_code}</small></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{e.joined || '-'}</td>
                    <td><input className="lo-in lo-n" type="number" min="0" max="366" step="0.5" disabled={!canEdit} value={r.cl_used} onChange={ev => set(e.emp_code, 'cl_used', ev.target.value)} aria-label={`Casual Leave taken by ${e.full_name}`} /></td>
                    <td><input className="lo-in lo-n" type="number" min="0" max="366" step="0.5" disabled={!canEdit} value={r.el_balance} onChange={ev => set(e.emp_code, 'el_balance', ev.target.value)} aria-label={`Earned Leave balance of ${e.full_name}`} /></td>
                    <td><input className="lo-in lo-note" maxLength={250} disabled={!canEdit} value={r.note} onChange={ev => set(e.emp_code, 'note', ev.target.value)} placeholder="Optional" aria-label={`Note for ${e.full_name}`} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!canEdit && <div style={{ marginTop: 10, fontSize: '.8rem', color: '#94a3b8' }}>You can only view this. The permission &quot;Manage Leave Year &amp; Opening Balances&quot; is needed to change it.</div>}
      </div>
    </div>
  );
}

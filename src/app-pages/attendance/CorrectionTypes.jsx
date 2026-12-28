import React, { useState, useEffect, useCallback } from 'react';
import Swal from 'sweetalert2';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const JH = () => ({ ...auth(), 'Content-Type': 'application/json' });

// Masters > Correction Types: the kinds of attendance correction an employee can ask for. Missed punch (in and out time) and Late coming (one time)
// are there to start with; HR adds more, for example "Early leaving" (one time: Left at) or "Forgot to punch on a field visit" (in and out time).
export default function CorrectionTypes() {
  const [rows, setRows] = useState([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', mode: 'both', time_label: '' });

  const load = useCallback(() => {
    fetch(`${API}/correction-types?all=1`, { headers: auth() }).then(r => r.json()).then(d => { setRows(d.types || []); setCanEdit(!!d.can_edit); }).catch(() => setRows([])).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const call = async (method, url, body, ok) => {
    setBusy(true);
    try {
      const res = await fetch(url, { method, headers: JH(), body: body ? JSON.stringify(body) : undefined });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      if (ok) Swal.fire({ icon: 'success', title: ok, timer: 1100, showConfirmButton: false });
      load(); return true;
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); return false; }
    finally { setBusy(false); }
  };
  const add = async (e) => {
    e.preventDefault();
    if (await call('POST', `${API}/correction-types`, form, 'Added')) setForm({ name: '', mode: 'both', time_label: '' });
  };
  const rename = async (t) => {
    const x = await Swal.fire({ title: 'Change the name', input: 'text', inputValue: t.name, showCancelButton: true, confirmButtonText: 'Save', inputValidator: v => (!v || v.trim().length < 2 ? 'Give a name' : null) });
    if (x.isConfirmed) call('PUT', `${API}/correction-types`, { id: t.id, name: x.value }, 'Saved');
  };
  const relabel = async (t) => {
    const x = await Swal.fire({ title: 'What is the time called?', input: 'text', inputValue: t.time_label, inputPlaceholder: 'for example Left at', showCancelButton: true, confirmButtonText: 'Save', inputValidator: v => (!v || !v.trim() ? 'Give a name' : null) });
    if (x.isConfirmed) call('PUT', `${API}/correction-types`, { id: t.id, time_label: x.value }, 'Saved');
  };
  const remove = async (t) => {
    const x = await Swal.fire({ icon: 'warning', title: `Delete "${t.name}"?`, text: 'It disappears from the list employees choose from.', showCancelButton: true, confirmButtonText: 'Delete', confirmButtonColor: '#dc2626' });
    if (x.isConfirmed) call('DELETE', `${API}/correction-types?id=${encodeURIComponent(t.id)}`, null, 'Deleted');
  };

  const inp = { height: 36, padding: '0 10px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: '.88rem', fontFamily: 'inherit', boxSizing: 'border-box', background: '#fff', color: '#0f172a' };
  return (
    <div>
      <style>{`
        .ct-card { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; padding:16px 18px; margin-bottom:14px; }
        .ct-card h3 { margin:0 0 3px; font-size:1rem; font-weight:700; color:#0f172a; } .ct-card p { margin:0 0 12px; font-size:.82rem; color:#64748b; line-height:1.5; }
        .ct-t { width:100%; border-collapse:collapse; } .ct-t th { text-align:left; background:#f8fafc; color:#64748b; font-size:.68rem; text-transform:uppercase; letter-spacing:.4px; padding:9px 12px; border-bottom:1px solid var(--brand-soft-2); }
        .ct-t td { padding:10px 12px; font-size:.84rem; border-bottom:1px solid var(--brand-tint); color:#334155; vertical-align:middle; }
        .ct-b { height:28px; padding:0 10px; border:1px solid #e2e8f0; background:#fff; border-radius:7px; font-size:.76rem; font-weight:600; cursor:pointer; color:#475569; margin-right:6px; } .ct-b:disabled { opacity:.5; cursor:not-allowed; }
        .ct-b.red { color:#b91c1c; border-color:#fecaca; }
        .ct-pill { padding:2px 9px; border-radius:20px; font-size:.7rem; font-weight:700; } .ct-on { background:#f0fdf4; color:#15803d; } .ct-off { background:#f1f5f9; color:#64748b; }
        .ct-opt { display:flex; gap:8px; align-items:flex-start; padding:9px 12px; border:1px solid #e2e8f0; border-radius:10px; cursor:pointer; margin-bottom:8px; font-size:.84rem; } .ct-opt.on { border-color:var(--brand); background:var(--brand-soft, var(--brand-tint)); }
        html[data-theme="dark"] .ct-card { background:var(--d-surface); border-color:var(--d-line); } html[data-theme="dark"] .ct-card h3 { color:var(--d-ink); }
        html[data-theme="dark"] .ct-t th { background:var(--d-surface-2); border-color:var(--d-line); } html[data-theme="dark"] .ct-t td { border-color:var(--d-line); color:var(--d-ink-2, #cbd5e1); }
        html[data-theme="dark"] .ct-card input[type=text] { background:var(--d-surface-2); border-color:var(--d-line); color:var(--d-ink); }
        html[data-theme="dark"] .ct-b { background:var(--d-surface-2); border-color:var(--d-line); color:var(--d-ink); } html[data-theme="dark"] .ct-opt { border-color:var(--d-line); } html[data-theme="dark"] .ct-opt.on { background:var(--d-surface-2); }
        html[data-theme="dark"] .ct-on { background:rgba(34,197,94,.15); color:#86efac; } html[data-theme="dark"] .ct-off { background:rgba(148,163,184,.15); color:#cbd5e1; }
      `}</style>
      <div className="ph">
        <div>
          <h1>Correction Types</h1>
          <p>The kinds of attendance correction an employee can ask for from My Attendance. Add a new one and it appears in their form at once.</p>
        </div>
      </div>

      <div className="ct-card">
        <h3>Types</h3>
        <p>Missed punch and Late coming are built in; they can be switched off but not deleted. A type that already has requests can be switched off instead of deleted.</p>
        <div style={{ overflowX: 'auto' }}>
          <table className="ct-t">
            <thead><tr><th style={{ width: 40 }}>#</th><th>Name</th><th>What the employee enters</th><th>When approved</th><th>Requests</th><th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {loading ? <tr><td colSpan="7" style={{ textAlign: 'center', padding: 24, color: '#94a3b8' }}>Loading...</td></tr> : rows.map((t, i) => (
                <tr key={t.id}>
                  <td style={{ color: '#94a3b8' }}>{i + 1}</td>
                  <td style={{ fontWeight: 600 }}>{t.name}{t.is_system ? <span style={{ marginLeft: 6, fontSize: '.66rem', color: '#94a3b8', fontWeight: 600 }}>BUILT IN</span> : null}</td>
                  <td>{t.mode === 'single' ? <>One time: <b>{t.time_label}</b></> : <>In time and out time</>}</td>
                  <td style={{ color: '#64748b' }}>{t.mode === 'single' ? 'Recorded as approved; the attendance is not changed' : 'The day\'s attendance is corrected'}</td>
                  <td>{t.used}</td>
                  <td><span className={'ct-pill ' + (t.is_active ? 'ct-on' : 'ct-off')}>{t.is_active ? 'On' : 'Off'}</span></td>
                  {canEdit && (
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="ct-b" disabled={busy} onClick={() => call('PUT', `${API}/correction-types`, { id: t.id, is_active: !t.is_active }, t.is_active ? 'Switched off' : 'Switched on')}>{t.is_active ? 'Switch off' : 'Switch on'}</button>
                      {!t.is_system && <button className="ct-b" disabled={busy} onClick={() => rename(t)}>Rename</button>}
                      {t.mode === 'single' && <button className="ct-b" disabled={busy} onClick={() => relabel(t)}>Time name</button>}
                      {!t.is_system && <button className="ct-b red" disabled={busy || t.used > 0} title={t.used > 0 ? 'Requests were made with this type: switch it off instead' : ''} onClick={() => remove(t)}>Delete</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {canEdit ? (
        <form className="ct-card" onSubmit={add}>
          <h3>Add a type</h3>
          <p>For example <b>Early leaving</b> (one time: Left at), <b>Field visit, no punch</b> (in time and out time) or <b>Half day request</b>.</p>
          <div style={{ display: 'grid', gap: 10, maxWidth: 560 }}>
            <input type="text" style={inp} maxLength={60} placeholder="Name of the type" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required aria-label="Name of the type" />
            <div>
              <label className={'ct-opt' + (form.mode === 'both' ? ' on' : '')}><input type="radio" name="ct-mode" checked={form.mode === 'both'} onChange={() => setForm(f => ({ ...f, mode: 'both' }))} /><span><b>In time and out time</b><br /><span style={{ color: '#64748b' }}>Like Missed punch: when approved, that day&apos;s attendance is corrected to these times.</span></span></label>
              <label className={'ct-opt' + (form.mode === 'single' ? ' on' : '')}><input type="radio" name="ct-mode" checked={form.mode === 'single'} onChange={() => setForm(f => ({ ...f, mode: 'single' }))} /><span><b>One time</b><br /><span style={{ color: '#64748b' }}>Like Late coming: the employee gives one time and a reason; when approved it is recorded as approved.</span></span></label>
            </div>
            {form.mode === 'single' && <input type="text" style={inp} maxLength={40} placeholder="What the time is called, for example Left at" value={form.time_label} onChange={e => setForm(f => ({ ...f, time_label: e.target.value }))} required aria-label="Name of the time" />}
            <div><button type="submit" className="btn-p" disabled={busy} style={{ height: 38, padding: '0 20px' }}>{busy ? 'Adding...' : 'Add type'}</button></div>
          </div>
        </form>
      ) : <div style={{ fontSize: '.8rem', color: '#94a3b8' }}>You can only view this. The permission &quot;Manage Correction Types&quot; is needed to change it.</div>}
    </div>
  );
}

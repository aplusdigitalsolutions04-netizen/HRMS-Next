import React, { useState, useEffect, useCallback } from 'react';
import Swal from 'sweetalert2';
import { API, auth, SettingsCard } from './shared';

const JH = () => ({ ...auth(), 'Content-Type': 'application/json' });
const CSS = `
.co-row { display:flex; gap:14px; align-items:center; justify-content:space-between; flex-wrap:wrap; border:1px solid var(--brand-soft-2); border-radius:11px; padding:11px 14px; margin-bottom:8px; background:#fff; }
.co-row.off { opacity:.55; }
.co-name { font-weight:700; color:#0f172a; font-size:.9rem; }
.co-meta { font-size:.76rem; color:#64748b; margin-top:2px; }
.co-btn { border:1px solid #e2e8f0; background:#fff; border-radius:8px; padding:6px 12px; font-size:.78rem; font-weight:600; cursor:pointer; color:#475569; }
.co-btn.pri { background:var(--brand); color:#fff; border-color:var(--brand); }
.co-form { border:1px solid var(--brand-soft-2); border-radius:12px; padding:16px; margin-bottom:16px; background:#fffaf5; display:flex; gap:12px; flex-wrap:wrap; align-items:flex-end; }
.co-lab { font-size:.74rem; font-weight:700; color:#64748b; display:block; margin-bottom:4px; text-transform:uppercase; letter-spacing:.3px; }
.co-in { height:36px; border:1px solid #e2e8f0; border-radius:8px; padding:0 10px; font-size:.84rem; background:#fff; color:#0f172a; }
.co-note { background:#f0f9ff; border:1px solid #bae6fd; color:#0c4a6e; border-radius:10px; padding:10px 14px; font-size:.82rem; margin-bottom:16px; line-height:1.5; }
`;

// Settings -> Companies (Admin only): the companies of this HRMS. With one company nothing changes anywhere; once there are two,
// the header shows a company switcher and every list shows the chosen company only.
export default function Companies() {
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${API}/companies?all=1`, { headers: auth() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || 'Could not load the companies');
      setList(d.companies); setErr('');
    } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    if (!form.name.trim()) { Swal.fire({ icon: 'warning', title: 'Please enter the company name' }); return; }
    setBusy(true);
    try {
      const r = await fetch(form.id ? `${API}/companies/${form.id}` : `${API}/companies`, { method: form.id ? 'PUT' : 'POST', headers: JH(), body: JSON.stringify({ name: form.name, code: form.code }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || 'Could not save the company');
      setForm(null); await load();
      Swal.fire({ icon: 'success', title: d.message, timer: 1400, showConfirmButton: false });
    } catch (e) { Swal.fire({ icon: 'error', title: 'Not saved', text: e.message }); }
    setBusy(false);
  };
  const toggle = async (c) => {
    try {
      const r = await fetch(`${API}/companies/${c.id}`, { method: 'PUT', headers: JH(), body: JSON.stringify({ is_active: !c.is_active }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || 'Could not change the company');
      await load();
    } catch (e) { Swal.fire({ icon: 'error', title: 'Not changed', text: e.message }); }
  };

  return (
    <SettingsCard title="Companies" desc="The companies run in this HRMS. Each company has its own people, departments, designations and company details.">
      <style>{CSS}</style>
      <div className="co-note">
        With one company, nothing looks different. When you add a second company, a company switcher appears at the top and every list shows the chosen company only.
        An employee is moved to another company on the employee's edit page. The company details (name, logo, address) are under Settings &rarr; Company, for the company chosen at the top. Who may work in which company is set on User Management.
      </div>
      {err && <div className="co-note" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' }}>{err}</div>}
      {form ? (
        <div className="co-form">
          <div><label className="co-lab">Company name</label><input className="co-in" style={{ width: 280 }} maxLength={150} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
          <div><label className="co-lab">Short code (optional)</label><input className="co-in" style={{ width: 130 }} maxLength={20} value={form.code || ''} onChange={e => setForm({ ...form, code: e.target.value.toUpperCase() })} /></div>
          <button className="co-btn pri" disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save'}</button>
          <button className="co-btn" onClick={() => setForm(null)}>Cancel</button>
        </div>
      ) : (
        <div style={{ marginBottom: 14 }}><button className="co-btn pri" onClick={() => setForm({ id: '', name: '', code: '' })}>+ Add company</button></div>
      )}
      {!list && !err && <div className="co-meta">Loading...</div>}
      {list && list.map(c => (
        <div key={c.id} className={`co-row${c.is_active ? '' : ' off'}`}>
          <div>
            <div className="co-name">{c.name}{c.code ? ` (${c.code})` : ''}{!c.is_active && ' (off)'}</div>
            <div className="co-meta">{c.employees} employee{c.employees === 1 ? '' : 's'}{c.logins > 0 ? ` · ${c.logins} login${c.logins === 1 ? '' : 's'} tied to this company` : ''}</div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="co-btn" onClick={() => setForm({ id: c.id, name: c.name, code: c.code || '' })}>Edit</button>
            <button className="co-btn" onClick={() => toggle(c)}>{c.is_active ? 'Turn off' : 'Turn on'}</button>
          </div>
        </div>
      ))}
    </SettingsCard>
  );
}

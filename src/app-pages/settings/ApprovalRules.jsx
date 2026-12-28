import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Swal from 'sweetalert2';
import { API, auth, SettingsCard } from './shared';

const JH = () => ({ ...auth(), 'Content-Type': 'application/json' });
const STEP_NAMES = { MANAGER: 'Reporting Manager', HR: 'HR (anyone who may approve it)', ROLE: 'A role', ADMIN: 'Admin (company head)' };
const blank = (module_key) => ({ id: '', module_key, name: '', requester_group: 'EMPLOYEE', match_types: [], min_days: '', steps: [{ type: 'MANAGER' }, { type: 'HR', escalate: true }, { type: 'ADMIN' }], is_active: true });

const CSS = `
.ar-sec { margin-bottom: 22px; }
.ar-sec h4 { margin: 0 0 8px; font-size: .95rem; display:flex; align-items:center; gap:10px; }
.ar-rule { display:flex; gap:14px; align-items:center; justify-content:space-between; flex-wrap:wrap; border:1px solid var(--brand-soft-2); border-radius:11px; padding:11px 14px; margin-bottom:8px; background:#fff; }
.ar-rule.off { opacity:.55; }
.ar-name { font-weight:700; color:#0f172a; font-size:.88rem; }
.ar-meta { font-size:.76rem; color:#64748b; margin-top:2px; }
.ar-flow { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:6px; }
.ar-chip { background:#f1f5f9; color:#334155; border-radius:50px; padding:3px 11px; font-size:.74rem; font-weight:700; }
.ar-chip.admin { background:#fef3c7; color:#92400e; } .ar-chip.role { background:#ede9fe; color:#5b21b6; } .ar-chip.mgr { background:#dbeafe; color:#1d4ed8; }
.ar-arrow { color:#94a3b8; font-size:.8rem; } .ar-up { color:#92400e; font-size:.68rem; font-weight:600; }
.ar-btn { border:1px solid #e2e8f0; background:#fff; border-radius:8px; padding:6px 12px; font-size:.78rem; font-weight:600; cursor:pointer; color:#475569; }
.ar-btn.pri { background:var(--brand); color:#fff; border-color:var(--brand); } .ar-btn.del { color:#b91c1c; border-color:#fecaca; }
.ar-form { border:1px solid var(--brand-soft-2); border-radius:12px; padding:16px; margin-bottom:18px; background:#fffaf5; }
.ar-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap:12px; margin-bottom:12px; }
.ar-lab { font-size:.74rem; font-weight:700; color:#64748b; display:block; margin-bottom:4px; text-transform:uppercase; letter-spacing:.3px; }
.ar-in { width:100%; height:36px; border:1px solid #e2e8f0; border-radius:8px; padding:0 10px; font-size:.84rem; background:#fff; color:#0f172a; }
.ar-step { display:flex; gap:10px; align-items:center; flex-wrap:wrap; padding:8px 10px; border:1px solid #e2e8f0; border-radius:9px; margin-bottom:6px; background:#fff; }
.ar-step b { color:#94a3b8; width:20px; }
.ar-note { background:#f0f9ff; border:1px solid #bae6fd; color:#0c4a6e; border-radius:10px; padding:10px 14px; font-size:.82rem; margin-bottom:16px; line-height:1.5; }
.ar-types { display:flex; gap:8px; flex-wrap:wrap; }
.ar-types label { display:inline-flex; gap:5px; align-items:center; font-size:.8rem; border:1px solid #e2e8f0; border-radius:50px; padding:3px 11px; cursor:pointer; background:#fff; color:#334155; }
html[data-theme="dark"] .ar-rule, html[data-theme="dark"] .ar-step, html[data-theme="dark"] .ar-in, html[data-theme="dark"] .ar-types label, html[data-theme="dark"] .ar-btn { background:var(--d-surface-2); border-color:var(--d-line); color:var(--d-ink); }
html[data-theme="dark"] .ar-form { background:var(--d-surface-2); border-color:var(--d-line); }
html[data-theme="dark"] .ar-name { color:var(--d-ink); } html[data-theme="dark"] .ar-meta { color:var(--d-ink-2); }
html[data-theme="dark"] .ar-chip { background:rgba(255,255,255,.08); color:var(--d-ink); } html[data-theme="dark"] .ar-btn.pri { background:var(--brand); color:#fff; }
html[data-theme="dark"] .ar-note { background:rgba(56,189,248,.1); border-color:rgba(56,189,248,.3); color:var(--d-ink); }
`;

// Settings > Approval Rules: who has to approve a request, depending on who asks and for what. Only the Admin sets them.
export default function ApprovalRules() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetch(`${API}/settings/approval-rules`, { headers: auth() }).then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.detail || 'Could not load'); setData(d); setErr(''); }).catch(e => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const roleName = useCallback((id) => (data?.roles || []).find(r => r.id === id)?.name || 'a role', [data]);
  const groupName = (g) => g === 'EMPLOYEE' ? 'Normal employees' : g === 'ANY' ? 'Anyone' : roleName(g);

  const save = async () => {
    setBusy(true);
    try {
      const body = { ...form, min_days: form.min_days === '' ? null : Number(form.min_days) };
      const res = await fetch(form.id ? `${API}/settings/approval-rules/${form.id}` : `${API}/settings/approval-rules`, { method: form.id ? 'PUT' : 'POST', headers: JH(), body: JSON.stringify(body) });
      const d = await res.json(); if (!res.ok) throw new Error(d.detail || 'Not saved');
      setForm(null); load();
      Swal.fire({ icon: 'success', title: 'Rule saved', text: 'It applies to new requests. Requests already on their way keep the route they started with.', timer: 2600, showConfirmButton: false });
    } catch (e) { Swal.fire({ icon: 'error', title: 'Not saved', text: e.message }); } finally { setBusy(false); }
  };
  const remove = async (r) => {
    const c = await Swal.fire({ icon: 'warning', title: 'Delete this rule?', text: `"${r.name}" will stop applying to new requests. Requests already on their way are not changed.`, showCancelButton: true, confirmButtonText: 'Delete', confirmButtonColor: '#dc2626', focusCancel: true });
    if (!c.isConfirmed) return;
    const res = await fetch(`${API}/settings/approval-rules/${r.id}`, { method: 'DELETE', headers: auth() });
    const d = await res.json().catch(() => ({})); if (!res.ok) { Swal.fire({ icon: 'error', title: 'Not deleted', text: d.detail || '' }); return; }
    load();
  };
  const toggle = async (r) => {
    await fetch(`${API}/settings/approval-rules/${r.id}`, { method: 'PUT', headers: JH(), body: JSON.stringify({ ...r, is_active: !r.is_active }) });
    load();
  };

  const setStep = (i, patch) => setForm(f => ({ ...f, steps: f.steps.map((s, j) => j === i ? { ...s, ...patch } : s) }));
  const addStep = () => setForm(f => ({ ...f, steps: [...f.steps, { type: 'ADMIN' }] }));
  const delStep = (i) => setForm(f => ({ ...f, steps: f.steps.filter((_, j) => j !== i) }));
  const kinds = form ? (data?.kinds?.[form.module_key] || []) : [];

  const flow = (r) => (
    <div className="ar-flow">
      {r.steps.map((s, i) => (
        <React.Fragment key={i}>
          {i > 0 && <span className="ar-arrow">&rarr;</span>}
          <span className={`ar-chip ${s.type === 'ADMIN' ? 'admin' : s.type === 'ROLE' ? 'role' : s.type === 'MANAGER' ? 'mgr' : ''}`}>{s.type === 'ROLE' ? roleName(s.role_id) : s.type === 'MANAGER' ? 'Reporting Manager' : s.type === 'ADMIN' ? 'Admin' : 'HR'}</span>
          {s.escalate && <span className="ar-up">(may send up)</span>}
        </React.Fragment>
      ))}
    </div>
  );

  const content = useMemo(() => {
    if (err) return <div style={{ color: '#b91c1c', padding: 14 }}>{err}</div>;
    if (!data) return <div style={{ padding: 14, color: '#94a3b8' }}>Loading...</div>;
    return Object.entries(data.modules).map(([mk, m]) => {
      const rules = data.rules.filter(r => r.module_key === mk);
      return (
        <div key={mk} className="ar-sec">
          <h4>{m.name} <button className="ar-btn" onClick={() => setForm(blank(mk))}>+ Add rule</button></h4>
          {rules.length === 0 && <div className="ar-meta" style={{ padding: '4px 2px' }}>No rule. Every request goes to the Reporting Manager, then HR.</div>}
          {rules.map(r => (
            <div key={r.id} className={`ar-rule${r.is_active ? '' : ' off'}`}>
              <div>
                <div className="ar-name">{r.name}{!r.is_active && ' (off)'}</div>
                <div className="ar-meta">
                  Raised by: <b>{groupName(r.requester_group)}</b>
                  {r.match_types.length > 0 && <> &middot; {m.kinds || 'Kind'}: <b>{r.match_types.join(', ')}</b></>}
                  {r.min_days > 0 && <> &middot; <b>{r.min_days} day{r.min_days === 1 ? '' : 's'} or more</b></>}
                </div>
                {flow(r)}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="ar-btn" onClick={() => toggle(r)}>{r.is_active ? 'Turn off' : 'Turn on'}</button>
                <button className="ar-btn" onClick={() => setForm({ ...r, min_days: r.min_days ?? '' })}>Edit</button>
                <button className="ar-btn del" onClick={() => remove(r)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      );
    });
  }, [data, err, roleName]);

  return (
    <SettingsCard title="Approval Rules" desc="Who has to approve a request. The first rule that fits the person and the request is used; with no rule, a request goes to the Reporting Manager, then HR.">
      <style>{CSS}</style>
      <div className="ar-note">
        <b>How it works.</b> Each step is one approval. <b>Admin</b> is the company head. A step marked <b>may send up</b> lets that person decide the request, or press <b>Send to Admin</b> to pass it to the next step. Nobody can approve their own request. A rule changes new requests only; requests already on their way keep their route.
        {data && <div style={{ marginTop: 6 }}>People by approval group: {Object.entries(data.people).map(([g, n]) => `${groupName(g)} ${n}`).join(' · ') || 'none'}. A person's group is set on the employee's edit page (Approval group).</div>}
      </div>

      {form && (
        <div className="ar-form">
          <h4 style={{ margin: '0 0 12px' }}>{form.id ? 'Edit rule' : 'New rule'}: {data.modules[form.module_key].name}</h4>
          <div className="ar-grid">
            <div><label className="ar-lab">Rule name</label><input className="ar-in" value={form.name} maxLength={120} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. HR leave goes to Admin" /></div>
            <div>
              <label className="ar-lab">Raised by</label>
              <select className="ar-in" value={form.requester_group} onChange={e => setForm({ ...form, requester_group: e.target.value })}>
                <option value="EMPLOYEE">Normal employees</option>
                {data.roles.map(r => <option key={r.id} value={r.id}>People in the role: {r.name}</option>)}
                <option value="ANY">Anyone</option>
              </select>
            </div>
            {(form.module_key === 'leave' || form.module_key === 'wfh') && (
              <div><label className="ar-lab">Days (optional)</label><input className="ar-in" type="number" min="0" step="0.5" value={form.min_days} onChange={e => setForm({ ...form, min_days: e.target.value })} placeholder="At least this many days" /></div>
            )}
          </div>
          {kinds.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <label className="ar-lab">{data.modules[form.module_key].kinds} (none ticked = all)</label>
              <div className="ar-types">{kinds.map(k => (
                <label key={k}><input type="checkbox" checked={form.match_types.includes(k)} onChange={() => setForm({ ...form, match_types: form.match_types.includes(k) ? form.match_types.filter(x => x !== k) : [...form.match_types, k] })} />{k}</label>
              ))}</div>
            </div>
          )}
          <label className="ar-lab">Approval steps, in order</label>
          {form.steps.map((s, i) => (
            <div key={i} className="ar-step">
              <b>{i + 1}</b>
              <select className="ar-in" style={{ width: 230 }} value={s.type} onChange={e => setStep(i, { type: e.target.value, role_id: undefined, escalate: e.target.value === 'ADMIN' ? false : s.escalate })}>
                {Object.entries(STEP_NAMES).filter(([k]) => k !== 'MANAGER' || i === 0).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              {s.type === 'ROLE' && (
                <select className="ar-in" style={{ width: 200 }} value={s.role_id || ''} onChange={e => setStep(i, { role_id: e.target.value })}>
                  <option value="">Choose the role</option>
                  {data.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              )}
              {s.type !== 'ADMIN' && i < form.steps.length - 1 && (
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: '.8rem' }} title="This person may approve it, or send it up to the next step instead">
                  <input type="checkbox" checked={!!s.escalate} onChange={e => setStep(i, { escalate: e.target.checked })} /> may send it up to the next step
                </label>
              )}
              <span style={{ flex: 1 }} />
              {form.steps.length > 1 && <button type="button" className="ar-btn del" onClick={() => delStep(i)}>Remove</button>}
            </div>
          ))}
          {form.steps.length < 5 && <button type="button" className="ar-btn" onClick={addStep}>+ Add a step</button>}
          <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
            <button className="ar-btn pri" disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save rule'}</button>
            <button className="ar-btn" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
      {content}
    </SettingsCard>
  );
}

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Swal from 'sweetalert2';
import { Link } from 'react-router-dom';
import Pagination from '../shared/Pagination';
import { Tabs, Dialog } from '@/lib/ui-motion';
import useStatusMaster from '../shared/useStatusMaster';
import HandoverFields from './HandoverFields';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const JH = () => ({ ...auth(), 'Content-Type': 'application/json' });
const STATUS_COLORS = { Available: ['#f0fdf4', '#15803d'], Assigned: ['var(--brand-soft)', 'var(--brand-dark)'], 'In repair': ['#fffbeb', '#b45309'], Lost: ['#fef2f2', '#b91c1c'], Retired: ['#f1f5f9', '#475569'] };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmt = (d) => { if (!d) return ''; try { return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return d; } };

const lab = { display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 };
const inp = { height: 40, padding: '0 12px', border: '1px solid #e2e8f0', borderRadius: 10, fontSize: 14, outline: 'none', width: '100%', boxSizing: 'border-box', fontFamily: 'inherit', background: '#fff' };

function Field({ label, children }) { return <div style={{ marginBottom: 10 }}><label style={lab}>{label}</label>{children}</div>; }

// Dropdown with every working employee and a search box inside it. Click the field, type to narrow the list, pick one.
function useEmployees() {
  const sm = useStatusMaster();
  const [all, setAll] = useState(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const out = [];
      for (let p = 1; p <= 30; p++) {
        const d = await fetch(`${API}/employee/manage?per_page=100&page=${p}`, { headers: auth() }).then(r => r.json()).catch(() => ({}));
        out.push(...(d.data || []));
        if (!d.data || out.length >= (d.total || 0)) break;
      }
      if (alive) setAll(out);
    })();
    return () => { alive = false; };
  }, []);
  const working = new Set(sm.employee.filter(x => x.is_working === 1 || x.is_working === true).map(x => x.code));
  const list = (all || []).filter(e => (working.size === 0 ? e.status !== 'dropped' : working.has(e.status))).sort((x, y) => String(x.full_name).localeCompare(String(y.full_name)));
  return { list, loading: all === null };
}

function EmployeeSelect({ value, onPick }) {
  const { list, loading } = useEmployees();
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => { if (!value && ref.current) ref.current.focus({ preventScroll: true }); }, [value]);
  const t = q.trim().toLowerCase();
  const shown = t ? list.filter(e => (String(e.full_name) + ' ' + String(e.emp_code) + ' ' + String(e.email_id || '')).toLowerCase().includes(t)) : list;

  // chosen: show who, with a way to change - no floating list, so nothing opens on top of the form
  if (value) {
    return (
      <div style={{ ...inp, display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--brand-soft)', borderColor: 'var(--brand-line)' }}>
        <b style={{ color: '#0f172a' }}>{value.label}</b>
        <button type="button" className="as-b" onClick={() => onPick(null)}>Change</button>
      </div>
    );
  }
  // not chosen yet: a search box and the matching employees right under it; the popup grows to hold the list
  return (
    <div style={{ position: 'relative' }}>
      <input ref={ref} style={inp} placeholder="Search by name, code or email..." autoComplete="off" value={q}
        onChange={e => setQ(e.target.value)} />
      {(
        <div role="listbox" style={{ marginTop: 6, maxHeight: 140, overflowY: 'scroll', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10 }}>
          {shown.length === 0 ? <div style={{ padding: 14, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>{loading ? 'Loading employees...' : 'No employee found'}</div>
            : shown.map(e => (
              <button key={e.id} type="button" role="option" onMouseDown={ev => ev.preventDefault()}
                onClick={() => { onPick({ id: e.id, label: `${e.full_name} (${e.emp_code})` }); setQ(''); }}
                style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '6px 12px', border: 'none', borderBottom: '1px solid #f8fafc', background: 'none', cursor: 'pointer', fontSize: 13 }}>
                <span style={{ width: 26, height: 26, borderRadius: '50%', background: 'var(--brand-soft-2)', color: 'var(--brand-dark)', fontWeight: 700, fontSize: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{String(e.full_name || '?').trim().charAt(0).toUpperCase()}</span>
                <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <b style={{ color: '#0f172a' }}>{e.full_name}</b>
                  <span style={{ color: '#94a3b8', fontSize: 12 }}>{e.designation ? ' - ' + e.designation : ''}</span>
                </span>
                <span style={{ color: '#64748b', fontWeight: 600, fontSize: 12 }}>{e.emp_code}</span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

// Type: a dropdown fed by the Asset Types master.
function TypeField({ value, types, onChange }) {
  const list = value && !types.includes(value) ? [value, ...types] : types;
  return (
    <>
      <select style={inp} value={value || ''} onChange={e => onChange(e.target.value)}>
        <option value="">{list.length === 0 ? 'No types yet' : 'Choose a type'}</option>
        {list.map(x => <option key={x} value={x}>{x}</option>)}
      </select>
      {list.length === 0 && <div style={{ marginTop: 4, fontSize: 11.5, color: '#b45309' }}>Add types with the Asset Types button on the Assets page.</div>}
    </>
  );
}

// Name: type it, or pick from names already used by other assets (suggestions appear right under the box).
function NameField({ value, names, onChange }) {
  const [focus, setFocus] = useState(false);
  const t = String(value || '').trim().toLowerCase();
  const matches = names.filter(n => n.toLowerCase() !== t && (t === '' || n.toLowerCase().includes(t))).slice(0, 6);
  return (
    <div style={{ position: 'relative' }}>
      <input style={inp} value={value || ''} placeholder="e.g. Dell Latitude 5420" autoComplete="off"
        onFocus={() => setFocus(true)} onBlur={() => setTimeout(() => setFocus(false), 150)} onChange={e => onChange(e.target.value)} />
      {focus && matches.length > 0 && (
        // floats over the fields below, so the form does not jump down while typing
        <div role="listbox" style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, zIndex: 20, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', boxShadow: '0 8px 24px rgba(15,23,42,.14)' }}>
          <div style={{ padding: '5px 12px', fontSize: 11, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.4px', background: '#f8fafc' }}>Already used</div>
          {matches.map(n => (
            <button key={n} type="button" role="option" onMouseDown={e => e.preventDefault()} onClick={() => { onChange(n); setFocus(false); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 12px', border: 'none', borderTop: '1px solid #f8fafc', background: 'none', cursor: 'pointer', fontSize: 13 }}>{n}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Assets() {
  const [tab, setTab] = useState('All');
  const [rows, setRows] = useState([]);
  const [counts, setCounts] = useState({});
  const [types, setTypes] = useState([]);
  const [allTypes, setAllTypes] = useState([]);
  const [names, setNames] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [search, setSearch] = useState('');
  const [typeF, setTypeF] = useState('');
  const [modal, setModal] = useState(null); // {kind:'add'|'edit'|'assign'|'return'|'history', asset}
  const [form, setForm] = useState({});
  const [pick, setPick] = useState(null);
  const [history, setHistory] = useState([]);
  const [given, setGiven] = useState([]);              // what goes with the asset (items, mail IDs, PIN)
  const [assignmentId, setAssignmentId] = useState(''); // whose list is open in "Details"
  const [canReveal, setCanReveal] = useState(false);
  const [saving, setSaving] = useState(false);
  const ready = useRef(false);
  const [loadErr, setLoadErr] = useState('');

  const load = useCallback((p = page, o = {}) => {
    setLoading(true);
    const st = o.status !== undefined ? o.status : tab;
    const q = o.search !== undefined ? o.search : search;
    const ty = o.type !== undefined ? o.type : typeF;
    const params = new URLSearchParams({ page: p, per_page: o.perPage || pageSize });
    if (st && st !== 'All') params.set('status', st);
    if (ty) params.set('type', ty);
    if (q.trim()) params.set('search', q.trim());
    setLoadErr('');
    fetch(`${API}/assets?${params}`, { headers: auth() }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.detail || `The server answered ${r.status}`); return d; })
      .then(d => { setRows(d.assets || []); setTotal(d.total || 0); setCounts(d.counts || {}); setTypes(d.types || []); setAllTypes(d.all_types || d.types || []); setNames(d.names || []); setPage(d.page || 1); })
      .catch(e => { setRows([]); setTotal(0); setLoadErr(e.message || 'Could not load the assets'); }).finally(() => setLoading(false));
  }, [page, tab, search, typeF, pageSize]);

  useEffect(() => { load(1); }, []);
  useEffect(() => {
    if (!ready.current) { ready.current = true; return; }
    const t = setTimeout(() => load(1, { search }), 350);
    return () => clearTimeout(t);
  }, [search]);

  const open = async (kind, asset) => {
    setPick(null); setHistory([]); setGiven([]); setAssignmentId(''); setCanReveal(false);
    let fresh = types;
    if (kind === 'add' || kind === 'edit') {
      try {
        const d = await fetch(`${API}/asset-types`, { headers: auth() }).then(x => x.json());
        fresh = (d.types || []).filter(t => t.is_active).map(t => t.name);
        setTypes(fresh); setAllTypes(prev => [...new Set([...prev, ...(d.types || []).map(t => t.name)])]);
      } catch { /* keep the list we have */ }
    }
    if (kind === 'add') setForm({ asset_type: '' });
    else if (kind === 'edit') setForm({ asset_tag: asset.asset_tag, asset_type: asset.asset_type, name: asset.name, serial_no: asset.serial_no || '', notes: asset.notes || '', status: asset.status });
    else if (kind === 'assign') setForm({ assigned_on: today(), condition_out: '', notes: '' });
    else if (kind === 'return') setForm({ returned_on: today(), condition_in: '', status_after: 'Available', notes: '' });
    setModal({ kind, asset });
    if (kind === 'details') loadGiven(asset.id);
    if (kind === 'history') {
      fetch(`${API}/assets/${asset.id}`, { headers: auth() }).then(r => r.json()).then(d => setHistory(d.history || [])).catch(() => {});
    }
  };

  // the saved list of one assignment (the current one when no id is given); passwords are not in it
  const loadGiven = (assetId, id = '') => {
    setGiven([]); setAssignmentId(id);
    fetch(`${API}/assets/${assetId}/handover${id ? `?assignment_id=${id}` : ''}`, { headers: auth() }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.detail || 'Could not load'); return d; })
      .then(d => { setAssignmentId(d.assignment_id); setCanReveal(true); setGiven((d.items || []).map(i => ({ ...i, key: i.id, serial_no: i.serial_no || '', secret: '', has_secret: !!i.has_secret }))); })
      .catch(e => Swal.fire({ icon: 'error', title: 'Error', text: e.message }));
  };
  const reveal = async (itemId) => {
    const r = await fetch(`${API}/assets/${modal.asset.id}/handover?assignment_id=${assignmentId}&reveal=${itemId}`, { headers: auth() });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { Swal.fire({ icon: 'error', title: 'Error', text: d.detail || 'Could not show it' }); return null; }
    return d.value;
  };
  // passwords travel under the name "secret", which the activity log hides
  const handoverBody = () => given.map(({ id, kind, name, serial_no, secret }) => ({ id, kind, name, serial_no, secret }));

  const send = async (url, method, body, okMsg) => {
    setSaving(true);
    try {
      const res = await fetch(url, { method, headers: JH(), body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      setModal(null);
      Swal.fire({ icon: 'success', title: okMsg || d.message, timer: 1400, showConfirmButton: false });
      load(page);
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); }
    finally { setSaving(false); }
  };

  const submit = (e) => {
    e.preventDefault();
    const k = modal.kind, a = modal.asset;
    if (k === 'add' || k === 'edit') {
      if (!String(form.asset_tag || '').trim()) { Swal.fire({ icon: 'warning', title: 'Enter the asset tag' }); return; }
      if (!String(form.name || '').trim()) { Swal.fire({ icon: 'warning', title: 'Enter the asset name' }); return; }
      if (!String(form.asset_type || '').trim()) { Swal.fire({ icon: 'warning', title: 'Choose the asset type', text: types.length === 0 ? 'There are no types yet. Close this form and add one with the Asset Types button.' : '' }); return; }
    }
    if (k === 'add') return send(`${API}/assets`, 'POST', form, 'Asset added');
    if (k === 'edit') return send(`${API}/assets/${a.id}`, 'PUT', form, 'Asset updated');
    if (k === 'assign') { if (!pick) { Swal.fire({ icon: 'warning', title: 'Pick an employee from the list' }); return; } return send(`${API}/assets/${a.id}/assign`, 'POST', { ...form, employee_id: pick.id, items: handoverBody() }, 'Assigned'); }
    if (k === 'details') return send(`${API}/assets/${a.id}/handover`, 'PUT', { items: handoverBody() }, 'Saved');
    if (k === 'return') return send(`${API}/assets/${a.id}/assign`, 'POST', { ...form, action: 'return' }, 'Returned');
  };

  const pill = (s) => { const c = STATUS_COLORS[s] || ['#f1f5f9', '#475569']; return <span style={{ background: c[0], color: c[1], padding: '2px 9px', borderRadius: 20, fontSize: 11.5, fontWeight: 700 }}>{s}</span>; };
  const all = Object.values(counts).reduce((t, n) => t + n, 0);
  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }));

  return (
    <div>
      <style>{`
        @media (min-width:769px) { .as-ph > div:first-child { flex:1 1 0; min-width:0; } .as-ph .ph-actions { margin-left:auto; flex-shrink:0; } }
        .as-t { width:100%; border-collapse:collapse; }
        .as-t th { background:#f8fafc; color:#64748b; font-weight:700; text-transform:uppercase; font-size:.68rem; letter-spacing:.4px; padding:9px 12px; border-bottom:1px solid var(--brand-soft-2); text-align:left; white-space:nowrap; }
        .as-t td { padding:8px 12px; font-size:.82rem; color:#334155; border-bottom:1px solid #f4f6fa; vertical-align:middle; }
        .as-b { height:28px; padding:0 10px; border-radius:7px; border:1px solid #e2e8f0; background:#fff; font-size:.75rem; font-weight:600; color:#475569; cursor:pointer; }
        .as-b:hover { border-color:var(--brand-line); color:var(--brand-dark); background:var(--brand-soft); }
        .as-b.pri { background:var(--brand); border-color:var(--brand); color:#fff; } .as-b.pri:hover { background:var(--brand-dark); color:#fff; }
        .as-card { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; overflow:hidden; }
      `}</style>

      <div className="ph as-ph">
        <div>
          <h1>Assets</h1>
          <p>Laptops, ID cards and other company items - who has each one, since when, and when it came back. Use the Asset Types button to manage the type list.</p>
        </div>
        <div className="ph-actions">
          <Link to="/masters/asset-types" className="btn-o">Asset Types</Link>
          <button className="btn-p" onClick={() => open('add')}>+ Add asset</button>
        </div>
      </div>

      <div className="tabs-bar">
        <Tabs id="asset-tabs" value={tab} onChange={v => { setTab(v); setPage(1); load(1, { status: v }); }} tabs={[
          { id: 'All', label: <>All ({all})</> },
          ...['Available', 'Assigned', 'In repair', 'Lost', 'Retired'].map(s => ({ id: s, label: <>{s} ({counts[s] || 0})</> })),
        ]} />
      </div>

      <div className="filters">
        <div className="f-search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
          <input type="text" placeholder="Search by tag, name, serial or employee..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <select value={typeF} onChange={e => { setTypeF(e.target.value); load(1, { type: e.target.value }); }} aria-label="Type">
          <option value="">All Types</option>
          {allTypes.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <button className="btn-reset" onClick={() => { setSearch(''); setTypeF(''); load(1, { search: '', type: '' }); }}>Reset</button>
      </div>

      <div className="as-card">
        <div style={{ overflowX: 'auto' }}>
          <table className="as-t">
            <thead><tr><th style={{ width: 40 }}>#</th><th>Tag</th><th>Asset Name</th><th>Type</th><th>Serial</th><th>Status</th><th>Assigned To</th><th>Emp ID</th><th>Since</th><th>Actions</th></tr></thead>
            <tbody>
              {loading ? <tr><td colSpan="10" style={{ textAlign: 'center', padding: 26, color: '#94a3b8' }}>Loading...</td></tr>
                : loadErr ? <tr><td colSpan="10" style={{ textAlign: 'center', padding: 30, color: '#b91c1c' }}>Could not load the assets: {loadErr}</td></tr>
                : rows.length === 0 ? <tr><td colSpan="10" style={{ textAlign: 'center', padding: 30, color: '#94a3b8' }}>No assets yet. Use &quot;Add asset&quot; to start.</td></tr>
                : rows.map((a, i) => (
                  <tr key={a.id}>
                    <td style={{ color: '#94a3b8' }}>{(page - 1) * pageSize + i + 1}</td>
                    <td style={{ fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>{a.asset_tag}</td>
                    <td>{a.name}</td>
                    <td>{a.asset_type}</td>
                    <td style={{ color: '#64748b' }}>{a.serial_no || '-'}</td>
                    <td>{pill(a.status)}</td>
                    <td style={{ fontWeight: a.holder_name ? 600 : 400 }}>{a.holder_name || '-'}</td>
                    <td style={{ color: '#64748b' }}>{a.holder_code || '-'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmt(a.assigned_on) || '-'}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, whiteSpace: 'nowrap' }}>
                        {a.status === 'Available' && <button className="as-b pri" onClick={() => open('assign', a)}>Assign</button>}
                        {a.status === 'Assigned' && <button className="as-b" onClick={() => open('details', a)} title="See or change the items, mail IDs and PIN given with this asset">Items &amp; Passwords</button>}
                        {a.status === 'Assigned' && <button className="as-b" onClick={() => open('return', a)}>Return</button>}
                        <button className="as-b" onClick={() => open('history', a)}>History</button>
                        <button className="as-b" onClick={() => open('edit', a)}>Edit</button>
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <div style={{ padding: '0 14px 12px' }}>
          <Pagination page={page} totalItems={total} pageSize={pageSize} itemLabel="assets" onPageChange={p => load(p)} onPageSizeChange={n => { setPageSize(n); load(1, { perPage: n }); }} />
        </div>
      </div>

      <Dialog open={!!modal} onClose={() => setModal(null)} width={modal && modal.kind === 'history' ? 940 : 840} label="Asset">
        {modal && (
          <form onSubmit={submit} noValidate>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, padding: '14px 18px', borderBottom: '1px solid #eef2f7' }}>
              <div style={{ minWidth: 0 }}>
                <h3 style={{ margin: 0, fontSize: '1rem' }}>
                  {modal.kind === 'add' ? 'Add asset' : modal.kind === 'edit' ? 'Edit asset' : modal.kind === 'assign' ? 'Assign asset' : modal.kind === 'return' ? 'Take asset back' : modal.kind === 'details' ? 'Items & passwords' : modal.kind === 'past' ? 'Items & passwords (returned)' : 'History'}
                </h3>
                {modal.asset && <div style={{ marginTop: 2, fontSize: 12.5, color: '#64748b' }}><b style={{ color: '#0f172a' }}>{modal.asset.asset_tag}</b> &middot; {modal.asset.name}{modal.asset.asset_type ? <> &middot; {modal.asset.asset_type}</> : null}</div>}
              </div>
              <button type="button" aria-label="Close" onClick={() => setModal(null)} style={{ border: 'none', background: '#f1f5f9', color: '#475569', width: 28, height: 28, borderRadius: 8, fontSize: 18, lineHeight: 1, cursor: 'pointer', flexShrink: 0 }}>&times;</button>
            </div>

            <div style={{ padding: '14px 18px 4px', maxHeight: '68vh', overflowY: 'auto' }}>
              {(modal.kind === 'add' || modal.kind === 'edit') && (<>
                <div style={{ display: 'flex', gap: 12 }}>
                  <div style={{ flex: 1 }}><Field label="Asset tag *"><input style={inp} required value={form.asset_tag || ''} onChange={set('asset_tag')} placeholder="e.g. LAP-014" /></Field></div>
                  <div style={{ flex: 1 }}><Field label="Type *"><TypeField value={form.asset_type} types={types} onChange={v => setForm(f => ({ ...f, asset_type: v }))} /></Field></div>
                </div>
                <Field label="Name *"><NameField value={form.name} names={names} onChange={v => setForm(f => ({ ...f, name: v }))} /></Field>
                <div style={{ display: 'flex', gap: 12 }}>
                  <div style={{ flex: 1 }}><Field label="Serial number"><input style={inp} value={form.serial_no || ''} onChange={set('serial_no')} /></Field></div>
                  {modal.kind === 'edit' && modal.asset.status !== 'Assigned' && (
                    <div style={{ flex: 1 }}><Field label="Status"><select style={inp} value={form.status} onChange={set('status')}>{['Available', 'In repair', 'Lost', 'Retired'].map(s => <option key={s}>{s}</option>)}</select></Field></div>
                  )}
                </div>
                <Field label="Notes"><textarea rows={2} style={{ ...inp, height: 'auto', padding: '8px 11px', resize: 'vertical' }} value={form.notes || ''} onChange={set('notes')} /></Field>
                {modal.kind === 'add' && <p style={{ margin: '0 0 10px', fontSize: 12.5, color: '#64748b' }}>Other items, mail IDs and PINs are filled in when you press <b>Assign</b>.</p>}
              </>)}

              {modal.kind === 'assign' && (<>
                <Field label="Employee *"><EmployeeSelect value={pick} onPick={setPick} /></Field>
                <div style={{ display: 'flex', gap: 12 }}>
                  <div style={{ flex: 1 }}><Field label="Given on"><input type="date" style={inp} value={form.assigned_on} max={today()} onChange={set('assigned_on')} /></Field></div>
                  <div style={{ flex: 1 }}><Field label="Condition"><input style={inp} value={form.condition_out} onChange={set('condition_out')} placeholder="New / Good" /></Field></div>
                </div>
                <Field label="Notes"><input style={inp} value={form.notes} onChange={set('notes')} /></Field>
                <HandoverFields rows={given} onChange={setGiven} />
              </>)}

              {modal.kind === 'details' && (<>
                <p style={{ margin: '0 0 10px', fontSize: 13, color: '#475569' }}>With <b>{modal.asset.holder_name}</b> since {fmt(modal.asset.assigned_on)}. Add or change what was given with this asset, then press <b>Save</b>.</p>
                <HandoverFields rows={given} onChange={setGiven} reveal={canReveal ? reveal : null} />
              </>)}

              {modal.kind === 'past' && <HandoverFields rows={given} onChange={setGiven} readOnly reveal={canReveal ? reveal : null} />}

              {modal.kind === 'return' && (<>
                <p style={{ margin: '0 0 10px', fontSize: 13, color: '#475569' }}>Currently with <b>{modal.asset.holder_name}</b> since {fmt(modal.asset.assigned_on)}.</p>
                <div style={{ display: 'flex', gap: 12 }}>
                  <div style={{ flex: 1 }}><Field label="Returned on"><input type="date" style={inp} value={form.returned_on} max={today()} onChange={set('returned_on')} /></Field></div>
                  <div style={{ flex: 1 }}><Field label="Condition now"><input style={inp} value={form.condition_in} onChange={set('condition_in')} placeholder="Good / Damaged" /></Field></div>
                </div>
                <Field label="After returning it is"><select style={inp} value={form.status_after} onChange={set('status_after')}>{['Available', 'In repair', 'Lost', 'Retired'].map(s => <option key={s}>{s}</option>)}</select></Field>
                <Field label="Notes"><input style={inp} value={form.notes} onChange={set('notes')} /></Field>
              </>)}

              {modal.kind === 'history' && (
                <div style={{ maxHeight: 320, overflowY: 'auto', paddingBottom: 10 }}>
                  {history.length === 0 ? <p style={{ color: '#94a3b8', fontSize: 13 }}>Nobody has held this asset yet.</p> : (
                    <table className="as-t"><thead><tr><th>Employee</th><th>Given</th><th>Returned</th><th>Condition</th><th>Given with it</th></tr></thead>
                      <tbody>{history.map(h => (
                        <tr key={h.id}><td>{h.full_name} <span style={{ color: '#94a3b8' }}>({h.emp_code})</span></td><td>{fmt(h.assigned_on)}</td><td>{h.returned_on ? fmt(h.returned_on) : <b style={{ color: 'var(--brand-dark)' }}>Still with them</b>}</td><td>{[h.condition_out, h.condition_in].filter(Boolean).join(' → ') || '-'}</td>
                          <td><button type="button" className="as-b" onClick={() => { setModal({ kind: 'past', asset: modal.asset }); loadGiven(modal.asset.id, h.id); }}>View</button></td></tr>
                      ))}</tbody></table>
                  )}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid #eef2f7', background: '#f8fafc', borderRadius: '0 0 14px 14px' }}>
              <button type="button" className="btn-o" onClick={() => setModal(null)}>{['history', 'past'].includes(modal.kind) ? 'Close' : 'Cancel'}</button>
              {!['history', 'past'].includes(modal.kind) && <button type="submit" className="btn-p" disabled={saving}>{saving ? 'Saving...' : modal.kind === 'assign' ? 'Assign' : 'Save'}</button>}
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}

import React, { useState, useEffect, useCallback } from 'react';
import Swal from 'sweetalert2';
import { Link } from 'react-router-dom';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const JH = () => ({ ...auth(), 'Content-Type': 'application/json' });

// Master list of internship durations (1 Month, 3 Months ...). An internship letter that uses the word {{internship_duration}} offers these
// when it is made (Letters > Make a letter). The list belongs to HR: add, rename or remove as needed.
export default function InternshipDurations() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetch(`${API}/masters/internship-durations`, { headers: auth() }).then(r => r.json()).then(d => setRows(d.durations || [])).catch(() => setRows([])).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (list, ok) => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/masters/internship-durations`, { method: 'PUT', headers: JH(), body: JSON.stringify({ durations: list }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      setRows(d.durations || list);
      if (ok) Swal.fire({ icon: 'success', title: ok, timer: 1100, showConfirmButton: false });
      return true;
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); return false; }
    finally { setBusy(false); }
  };
  const add = async (e) => {
    e.preventDefault();
    const v = name.trim();
    if (!v) return;
    if (rows.some(r => r.toLowerCase() === v.toLowerCase())) { Swal.fire({ icon: 'info', title: 'Already in the list' }); return; }
    if (await save([...rows, v], 'Added')) setName('');
  };
  const rename = async (i) => {
    const x = await Swal.fire({ title: 'Rename', input: 'text', inputValue: rows[i], showCancelButton: true, confirmButtonText: 'Save', inputValidator: v => (!v || !v.trim() ? 'Enter a duration' : null) });
    if (x.isConfirmed) save(rows.map((r, j) => (j === i ? x.value.trim() : r)), 'Saved');
  };
  const remove = async (i) => {
    const x = await Swal.fire({ icon: 'warning', title: `Remove "${rows[i]}"?`, text: 'Letters already made stay as they are.', showCancelButton: true, confirmButtonText: 'Remove', confirmButtonColor: '#dc2626' });
    if (x.isConfirmed) save(rows.filter((_, j) => j !== i), 'Removed');
  };

  return (
    <div>
      <style>{`
        .idr-t { width:100%; border-collapse:collapse; }
        .idr-t th { background:#f8fafc; color:#64748b; font-weight:700; text-transform:uppercase; font-size:.68rem; letter-spacing:.4px; padding:9px 12px; border-bottom:1px solid var(--brand-soft-2); text-align:left; }
        .idr-t td { padding:9px 12px; font-size:.86rem; color:#334155; border-bottom:1px solid #f4f6fa; }
        .idr-act { display:flex; gap:6px; align-items:center; flex-wrap:nowrap; white-space:nowrap; }
        .idr-b { display:inline-flex; align-items:center; justify-content:center; height:28px; padding:0 12px; width:auto; border-radius:7px; border:1px solid #e2e8f0; background:#fff; font-size:.75rem; font-weight:600; color:#475569; cursor:pointer; white-space:nowrap; }
        .idr-b:hover:not(:disabled) { border-color:var(--brand-line); color:var(--brand-dark); background:var(--brand-soft); } .idr-b.del:hover:not(:disabled) { border-color:#fecaca; color:#b91c1c; background:#fef2f2; }
        .idr-b:disabled { opacity:.55; cursor:not-allowed; }
        html[data-theme="dark"] .idr-card { background:var(--d-surface) !important; border-color:var(--d-line) !important; }
        html[data-theme="dark"] .idr-t th { background:var(--d-surface-2); color:var(--d-ink-2); border-color:var(--d-line); }
        html[data-theme="dark"] .idr-t td { color:var(--d-ink); border-color:var(--d-line); }
        html[data-theme="dark"] .idr-b { background:transparent; border-color:var(--d-line); color:var(--d-ink-2); }
        html[data-theme="dark"] .idr-b:hover:not(:disabled) { background:var(--d-surface-2); color:var(--d-ink); border-color:var(--brand); }
        html[data-theme="dark"] .idr-b.del { color:#f87171; border-color:rgba(248,113,113,.35); }
        html[data-theme="dark"] .idr-b.del:hover:not(:disabled) { background:rgba(248,113,113,.12); color:#fca5a5; border-color:rgba(248,113,113,.6); }
      `}</style>
      <div className="ph">
        <div>
          <h1>Internship Durations</h1>
          <p>The lengths an internship letter can name. Write <b>{'{{internship_duration}}'}</b> in the text of the letter (Letters &gt; Letter texts) and Make a letter will offer this list.</p>
        </div>
        <div className="ph-actions"><Link to="/letters/texts" className="btn-o">Letter texts</Link></div>
      </div>

      <form onSubmit={add} className="filters" style={{ marginBottom: 12 }}>
        <div className="f-search" style={{ minWidth: 220, flex: 1 }}>
          <input type="text" placeholder="New duration, for example 45 Days" value={name} maxLength={40} onChange={e => setName(e.target.value)} style={{ paddingLeft: 12 }} aria-label="New duration" />
        </div>
        <button type="submit" className="btn-p" disabled={busy || !name.trim()}>+ Add duration</button>
      </form>

      <div className="idr-card" style={{ background: '#fff', border: '1px solid var(--brand-soft-2)', borderRadius: 12, overflow: 'hidden' }}>
        <table className="idr-t">
          <thead><tr><th style={{ width: 50 }}>#</th><th>Duration</th><th style={{ width: 200 }}>Actions</th></tr></thead>
          <tbody>
            {loading ? <tr><td colSpan="3" style={{ textAlign: 'center', padding: 24, color: '#94a3b8' }}>Loading...</td></tr>
              : rows.length === 0 ? <tr><td colSpan="3" style={{ textAlign: 'center', padding: 28, color: '#94a3b8' }}>No duration yet. Add one above.</td></tr>
              : rows.map((r, i) => (
                <tr key={r + i}>
                  <td style={{ color: '#94a3b8' }}>{i + 1}</td>
                  <td style={{ fontWeight: 600 }}>{r}</td>
                  <td><div className="idr-act"><button className="idr-b" disabled={busy} onClick={() => rename(i)}>Rename</button><button className="idr-b del" disabled={busy} onClick={() => remove(i)}>Remove</button></div></td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

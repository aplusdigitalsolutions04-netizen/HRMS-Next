import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Tabs } from '@/lib/ui-motion';
import useLiveRefresh from '@/lib/live';
import { appLocale } from '@/lib/app-config-client';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const fmtDate = (d) => { try { return new Date(d + 'T00:00:00').toLocaleDateString(appLocale(), { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return d || '—'; } };

export const REQUEST_STYLES = `
.re-card { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; overflow:hidden; }
.re-t { width:100%; border-collapse:collapse; }
.re-t th { background:#f8fafc; color:#64748b; font-weight:700; text-transform:uppercase; font-size:.68rem; letter-spacing:.4px; padding:10px 14px; border-bottom:1px solid var(--brand-soft-2); text-align:left; white-space:nowrap; }
.re-t td { padding:11px 14px; font-size:.84rem; color:#334155; border-bottom:1px solid #f4f6fa; vertical-align:middle; }
.re-row { cursor:pointer; } .re-row:hover td { background:var(--brand-tint); }
.re-name { font-weight:600; color:#0f172a; } .re-sub { font-size:.72rem; color:#94a3b8; font-weight:500; }
.re-num { text-align:center; font-weight:700; } .re-zero { color:#cbd5e1; font-weight:600; }
.re-mh td { background:var(--brand-tint); font-weight:700; color:#0f172a; border-top:1px solid var(--brand-soft-2); }
.re-go { color:var(--brand); font-weight:600; font-size:.8rem; white-space:nowrap; }
.re-chip { display:inline-block; padding:2px 10px; border-radius:20px; font-weight:700; font-size:12px; }
.re-seg { display:inline-flex; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden; background:#fff; }
.re-seg button { border:none; background:transparent; padding:8px 16px; font-size:13px; font-weight:600; color:#64748b; cursor:pointer; font-family:inherit; }
.re-seg button.on { background:var(--brand); color:#fff; }
html[data-theme="dark"] .re-card { background:var(--d-surface); border-color:var(--d-line); }
html[data-theme="dark"] .re-t th { background:var(--d-surface-2); color:var(--d-ink-3); border-bottom-color:var(--d-line); }
html[data-theme="dark"] .re-t td { color:var(--d-ink-2); border-bottom-color:var(--d-line); }
html[data-theme="dark"] .re-name { color:var(--d-ink); }
html[data-theme="dark"] .re-mh td { background:var(--d-surface-2); color:var(--d-ink); border-top-color:var(--d-line); }
html[data-theme="dark"] .re-row:hover td { background:var(--d-surface-2); }
html[data-theme="dark"] .re-seg { background:var(--d-surface); border-color:var(--d-line); }
html[data-theme="dark"] .re-seg button { color:var(--d-ink-2); } html[data-theme="dark"] .re-seg button.on { color:#fff; }
`;

// The Employee-wise view of Leave Management and WFH Management: one line for each employee (how many requests, in which state).
// A press opens that employee's own page with everything they applied for.  kind: 'leave' | 'wfh'
export default function RequestEmployeeSummary({ kind }) {
  const navigate = useNavigate();
  const isLeave = kind === 'leave';
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('Pending');
  const [search, setSearch] = useState('');

  const load = useCallback(() => {
    const url = isLeave ? `${API}/leave/admin/requests?summary=1` : `${API}/wfh/admin/requests?summary=1&scope=all`;
    fetch(url, { headers: auth() })
      .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.detail || d.message || `The list could not be loaded (error ${r.status})`); return d; })
      .then(d => { setRows(d.summary || []); setErr(''); })
      .catch(e => { setRows([]); setErr(e.message || 'The list could not be loaded'); })
      .finally(() => setLoading(false));
  }, [isLeave]);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load);

  const sum = (k) => rows.reduce((t, r) => t + (r[k] || 0), 0);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => {
      if (q && !`${r.name} ${r.emp_code}`.toLowerCase().includes(q)) return false;
      if (tab === 'Pending') return r.pending > 0 || r.with_manager > 0;
      if (tab === 'Approved') return r.approved > 0;
      if (tab === 'Rejected') return r.rejected > 0;
      return true;
    });
  }, [rows, tab, search]);
  const open = (code) => navigate(`/${kind}/manage/employee/${encodeURIComponent(code)}`);
  const cols = isLeave ? 9 : 8;
  const cell = (v, color) => <td className="re-num">{v ? <span style={{ color }}>{v}</span> : <span className="re-zero">0</span>}</td>;

  return (
    <div>
      <style>{REQUEST_STYLES}</style>
      <div className="tabs-bar">
        <Tabs id={`${kind}-emp-tabs`} value={tab} onChange={setTab} tabs={[
          { id: 'Pending', label: <>Pending ({sum('pending') + sum('with_manager')})</> },
          { id: 'Approved', label: <>Approved ({sum('approved')})</> },
          { id: 'Rejected', label: <>Rejected ({sum('rejected')})</> },
          { id: 'All', label: <>All ({sum('total')})</> },
        ]} />
      </div>
      <div className="filters">
        <div className="f-search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
          <input type="text" placeholder="Search by employee name or code..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <button className="btn-reset" onClick={() => { setSearch(''); setTab('All'); }}>Reset</button>
      </div>
      {err && <div style={{ margin: '0 0 12px', padding: '10px 14px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13 }}>{err}</div>}
      <div className="re-card">
        <div style={{ overflowX: 'auto' }}>
          <table className="re-t">
            <thead>
              <tr>
                <th style={{ width: 40 }}>#</th><th>Employee</th>
                <th style={{ textAlign: 'center' }}>Pending</th><th style={{ textAlign: 'center' }}>With manager</th><th style={{ textAlign: 'center' }}>Approved</th><th style={{ textAlign: 'center' }}>Rejected</th>
                {isLeave && <th style={{ textAlign: 'center' }}>Cancelled</th>}
                <th>Latest</th><th></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={cols + 1} style={{ textAlign: 'center', padding: 26, color: '#94a3b8' }}>Loading...</td></tr>
              ) : shown.length === 0 ? (
                <tr><td colSpan={cols + 1} style={{ textAlign: 'center', padding: 30, color: '#94a3b8' }}>No employee here has {tab === 'All' ? 'a' : tab.toLowerCase()} {isLeave ? 'leave' : 'WFH'} request.</td></tr>
              ) : shown.map((r, i) => (
                <tr key={r.emp_code} className="re-row" onClick={() => open(r.emp_code)}>
                  <td style={{ color: '#94a3b8' }}>{i + 1}</td>
                  <td><div className="re-name">{r.name}</div><div className="re-sub">{r.emp_code}{r.designation ? ` · ${r.designation}` : ''}</div></td>
                  <td className="re-num">{r.pending ? <span className="re-chip" style={{ background: '#fffbeb', color: '#b45309' }}>{r.pending}</span> : <span className="re-zero">0</span>}</td>
                  {cell(r.with_manager, '#b45309')}
                  {cell(r.approved, '#15803d')}
                  {cell(r.rejected, '#b91c1c')}
                  {isLeave && cell(r.cancelled, '#64748b')}
                  <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.latest)}</td>
                  <td style={{ textAlign: 'right' }}><span className="re-go">View requests &rarr;</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

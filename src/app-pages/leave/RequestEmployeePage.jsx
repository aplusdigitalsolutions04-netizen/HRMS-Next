import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Swal from 'sweetalert2';
import { Tabs } from '@/lib/ui-motion';
import useLiveRefresh from '@/lib/live';
import { appLocale } from '@/lib/app-config-client';
import { REQUEST_STYLES } from './RequestEmployeeSummary';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const ymd = (v) => { try { const d = new Date(v); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; } catch { return ''; } };
const fmtDate = (v) => { try { return new Date(v).toLocaleDateString(appLocale(), { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return '—'; } };
const monthLabel = (ym) => { const [y, m] = String(ym).split('-').map(Number); return y && m ? new Date(y, m - 1, 1).toLocaleDateString(appLocale(), { month: 'long', year: 'numeric' }) : ym; };
const daysBetween = (a, b) => Math.max(1, Math.round((new Date(ymd(b)) - new Date(ymd(a))) / 86400000) + 1);

// One employee's leave (or WFH) requests: what they applied for, the reason, and where it stands; Approve / Reject here for the ones that wait for HR.
// Opened from the Employee-wise view of Leave Management / WFH Management.  kind: 'leave' | 'wfh'
export default function RequestEmployeePage({ kind }) {
  const { code } = useParams();
  const navigate = useNavigate();
  const isLeave = kind === 'leave';
  const label = isLeave ? 'Leave' : 'WFH';
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('Pending');
  const [month, setMonth] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    const url = isLeave ? `${API}/leave/admin/requests?emp_code=${encodeURIComponent(code)}&per_page=500` : `${API}/wfh/admin/requests?scope=all&emp_code=${encodeURIComponent(code)}&per_page=500`;
    fetch(url, { headers: auth() })
      .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.detail || d.message || `The requests could not be loaded (error ${r.status})`); return d; })
      .then(d => { setRows(isLeave ? (d.requests || []) : (d.data || [])); setErr(''); })
      .catch(e => { setRows([]); setErr(e.message || 'The requests could not be loaded'); })
      .finally(() => setLoading(false));
  }, [isLeave, code]);
  useEffect(() => { setLoading(true); load(); }, [load]);
  useLiveRefresh(load);

  const st = (r) => String(r.status || '').toLowerCase();
  const name = rows[0] ? (rows[0].emp_name || rows[0].full_name) : code;
  const info = rows[0] ? [rows[0].designation, rows[0].emp_dept].filter(Boolean).join(' · ') : '';
  const counts = useMemo(() => { const c = { pending: 0, approved: 0, rejected: 0, cancelled: 0 }; rows.forEach(r => { c[st(r)] = (c[st(r)] || 0) + 1; }); return c; }, [rows]);
  const months = useMemo(() => [...new Set(rows.map(r => ymd(r.start_date).slice(0, 7)))].sort().reverse(), [rows]);
  const shown = rows.filter(r => (tab === 'All' || st(r) === tab.toLowerCase()) && (!month || ymd(r.start_date).slice(0, 7) === month));
  const groups = useMemo(() => {
    const g = new Map();
    [...shown].sort((a, b) => ymd(b.start_date).localeCompare(ymd(a.start_date))).forEach(r => { const k = ymd(r.start_date).slice(0, 7); if (!g.has(k)) g.set(k, []); g.get(k).push(r); });
    return [...g];
  }, [shown]);
  const numberOf = (() => { const m = new Map(); let n = 0; groups.forEach(([, list]) => list.forEach(r => m.set(r.id, ++n))); return m; })();

  const decide = async (r, action) => {
    let reason = '';
    if (action === 'reject') {
      const x = await Swal.fire({ title: `Reject this ${label} request?`, input: 'text', inputPlaceholder: 'Reason (the employee will see it)', showCancelButton: true, confirmButtonText: 'Reject', confirmButtonColor: '#dc2626', inputValidator: v => (!v || !v.trim() ? 'Please write a reason' : null) });
      if (!x.isConfirmed) return;
      reason = x.value.trim();
    } else {
      const x = await Swal.fire({ icon: 'question', title: `Approve this ${label} request?`, html: `<b>${name}</b>: ${fmtDate(r.start_date)}${ymd(r.start_date) !== ymd(r.end_date) ? ' to ' + fmtDate(r.end_date) : ''}`, showCancelButton: true, confirmButtonText: 'Approve', confirmButtonColor: 'var(--brand)' });
      if (!x.isConfirmed) return;
    }
    setBusy(String(r.id));
    try {
      const res = await fetch(`${API}/${kind}/${r.id}/${action}`, { method: 'PUT', headers: { ...auth(), 'Content-Type': 'application/json' }, body: action === 'reject' ? JSON.stringify({ reason }) : undefined });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.detail || d.message || 'Failed');
      Swal.fire({ icon: 'success', title: d.message || 'Done', timer: 1600, showConfirmButton: false });
      load();
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); }
    finally { setBusy(''); }
  };

  const pill = (s) => {
    const m = { pending: ['#fffbeb', '#b45309', 'Pending'], approved: ['#f0fdf4', '#15803d', 'Approved'], rejected: ['#fef2f2', '#b91c1c', 'Rejected'], cancelled: ['#f1f5f9', '#64748b', 'Cancelled'] }[String(s).toLowerCase()] || ['#f1f5f9', '#475569', s];
    return <span className="re-chip" style={{ background: m[0], color: m[1] }}>{m[2]}</span>;
  };
  const all = rows.length;
  const cols = isLeave ? 8 : 7;

  return (
    <div>
      <style>{REQUEST_STYLES}</style>
      <div className="ph">
        <div>
          <button type="button" onClick={() => navigate(`/${kind}/manage`)} style={{ background: 'none', border: 'none', color: 'var(--brand)', fontWeight: 600, fontSize: '.85rem', cursor: 'pointer', padding: 0, fontFamily: 'inherit', marginBottom: 6 }}>&larr; All employees</button>
          <h1>{name} <span style={{ color: '#94a3b8', fontWeight: 500, fontSize: '1rem' }}>({code})</span></h1>
          <p>{info ? info + '. ' : ''}Everything this employee applied for under {isLeave ? 'Leave' : 'Work From Home'}, by month.</p>
        </div>
      </div>
      <div className="tabs-bar">
        <Tabs id={`${kind}-one-tabs`} value={tab} onChange={setTab} tabs={[
          { id: 'Pending', label: <>Pending ({counts.pending})</> },
          { id: 'Approved', label: <>Approved ({counts.approved})</> },
          { id: 'Rejected', label: <>Rejected ({counts.rejected})</> },
          ...(isLeave ? [{ id: 'Cancelled', label: <>Cancelled ({counts.cancelled})</> }] : []),
          { id: 'All', label: <>All ({all})</> },
        ]} />
      </div>
      <div className="filters">
        <select value={month} onChange={e => setMonth(e.target.value)} aria-label="Month">
          <option value="">All months</option>
          {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
        <button className="btn-reset" onClick={() => setMonth('')}>Reset</button>
      </div>
      {err && <div style={{ margin: '0 0 12px', padding: '10px 14px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13 }}>{err}</div>}
      <div className="re-card">
        <div style={{ overflowX: 'auto' }}>
          <table className="re-t">
            <thead>
              <tr><th style={{ width: 40 }}>#</th>{isLeave && <th>Type</th>}<th>Dates</th><th style={{ textAlign: 'center' }}>Days</th><th>Reason</th><th>Applied</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={cols + 1} style={{ textAlign: 'center', padding: 26, color: '#94a3b8' }}>Loading...</td></tr>
              ) : groups.length === 0 ? (
                <tr><td colSpan={cols + 1} style={{ textAlign: 'center', padding: 30, color: '#94a3b8' }}>No {tab === 'All' ? '' : tab.toLowerCase() + ' '}{label} requests{month ? ' for this month' : ''}.</td></tr>
              ) : groups.map(([ym, list]) => (
                <React.Fragment key={ym}>
                  <tr className="re-mh"><td colSpan={cols + 1}>{monthLabel(ym)} <span style={{ color: '#94a3b8', fontWeight: 500 }}>&middot; {list.length} request{list.length > 1 ? 's' : ''}{list.filter(x => st(x) === 'pending').length ? ` · ${list.filter(x => st(x) === 'pending').length} pending` : ''}</span></td></tr>
                  {list.map(r => (
                    <tr key={r.id}>
                      <td style={{ color: '#94a3b8' }}>{numberOf.get(r.id)}</td>
                      {isLeave && <td style={{ whiteSpace: 'nowrap' }}>{r.leave_type}</td>}
                      <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{fmtDate(r.start_date)}{ymd(r.start_date) !== ymd(r.end_date) ? ` – ${fmtDate(r.end_date)}` : ''}</td>
                      <td style={{ textAlign: 'center' }}>{isLeave && r.duration ? r.duration : daysBetween(r.start_date, r.end_date)}</td>
                      <td style={{ maxWidth: 300 }}>{r.reason}{r.rejection_reason && <div className="re-sub">Rejected: {r.rejection_reason}</div>}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.applied_on)}</td>
                      <td>{pill(r.status)}{r.with_manager ? <div style={{ fontSize: 11.5, color: '#b45309', marginTop: 3 }}>With the manager{r.manager_name ? ': ' + r.manager_name : ''}</div> : null}</td>
                      <td>
                        {st(r) === 'pending' && !r.with_manager ? (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button disabled={busy === String(r.id)} onClick={() => decide(r, 'approve')} style={{ height: 30, padding: '0 12px', borderRadius: 7, border: '1px solid var(--brand)', background: 'var(--brand)', color: '#fff', fontWeight: 600, fontSize: '.78rem', cursor: 'pointer' }}>Approve</button>
                            <button disabled={busy === String(r.id)} onClick={() => decide(r, 'reject')} style={{ height: 30, padding: '0 12px', borderRadius: 7, border: '1px solid #fecaca', background: 'transparent', color: '#dc2626', fontWeight: 600, fontSize: '.78rem', cursor: 'pointer' }}>Reject</button>
                          </div>
                        ) : <span style={{ fontSize: '.72rem', color: '#94a3b8' }}>{r.reviewed_by || ''}</span>}
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

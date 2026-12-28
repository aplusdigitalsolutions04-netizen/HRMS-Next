import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Swal from 'sweetalert2';
import useStatusMaster, { pillStyle } from '../shared/useStatusMaster';
import { Tabs } from '@/lib/ui-motion';
import useLiveRefresh from '@/lib/live';
import CorrectionChange from './CorrectionChange';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const fmtDate = (d) => { try { return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return d; } };
const dayName = (d) => { try { return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long' }); } catch { return ''; } };
const monthLabel = (ym) => { const [y, m] = String(ym).split('-').map(Number); return y && m ? new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : ym; };
const hm = (t) => (t && String(t) !== '--:--' ? String(t).slice(0, 5) : '--:--');

// One employee's correction requests: what each one asks to change (the time recorded now and the time asked for), the reason, and the
// buttons to approve or reject it. Opened from the list on Attendance Corrections. The days are grouped by the month they are for.
export default function AttendanceCorrectionEmployee() {
  const { code } = useParams();
  const navigate = useNavigate();
  const sm = useStatusMaster();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState('Pending');
  const [month, setMonth] = useState('');
  const [busy, setBusy] = useState('');
  const [rules, setRules] = useState(null);
  useEffect(() => { fetch(`${API}/my-attendance/correction-window`, { headers: auth() }).then(r => r.json()).then(d => setRules(d.full_day_hours ? d : null)).catch(() => {}); }, []);

  const load = useCallback(() => {
    fetch(`${API}/attendance/regularization?emp_code=${encodeURIComponent(code)}&per_page=500`, { headers: auth() })
      .then(r => r.json())
      .then(d => { setErr(d.requests ? '' : (d.detail || 'The requests could not be loaded.')); setRows(d.requests || []); })
      .catch(() => { setErr('The requests could not be loaded. Check the connection and try again.'); setRows([]); })
      .finally(() => setLoading(false));
  }, [code]);
  useEffect(() => { setLoading(true); load(); }, [load]);
  useLiveRefresh(load);

  const name = (rows[0] && rows[0].employee_name) || code;
  const counts = useMemo(() => { const c = { Pending: 0, Approved: 0, Rejected: 0 }; rows.forEach(r => { c[r.status] = (c[r.status] || 0) + 1; }); return c; }, [rows]);
  const months = useMemo(() => [...new Set(rows.map(r => String(r.attendance_date).slice(0, 7)))].sort().reverse(), [rows]);
  const shown = rows.filter(r => (tab === 'All' || r.status === tab) && (!month || String(r.attendance_date).slice(0, 7) === month));
  // newest day first, in one block for each month
  const groups = useMemo(() => {
    const g = new Map();
    [...shown].sort((a, b) => String(b.attendance_date).localeCompare(String(a.attendance_date))).forEach(r => {
      const k = String(r.attendance_date).slice(0, 7); if (!g.has(k)) g.set(k, []); g.get(k).push(r);
    });
    return [...g];
  }, [shown]);

  const numberOf = (() => { const m = new Map(); let n = 0; groups.forEach(([, list]) => list.forEach(r => m.set(r.id, ++n))); return m; })();

  const sendUp = async (r) => {
    const x = await Swal.fire({ icon: 'question', title: 'Send to HR?', text: 'HR will decide this request. You can add a short note for HR.', input: 'text', inputPlaceholder: 'Note (optional)', showCancelButton: true, confirmButtonText: 'Send to HR' });
    if (!x.isConfirmed) return;
    setBusy(r.id);
    try {
      const res = await fetch(`${API}/approvals/escalate`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'regularization', id: r.id, note: (x.value || '').trim() }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      Swal.fire({ icon: 'success', title: d.message, timer: 1500, showConfirmButton: false });
      load();
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); }
    finally { setBusy(''); }
  };

  const decide = async (r, action) => {
    let note = '';
    if (action === 'reject') {
      const x = await Swal.fire({ title: 'Reject this request?', input: 'text', inputPlaceholder: 'Reason (the employee will see it)', showCancelButton: true, confirmButtonText: 'Reject', confirmButtonColor: '#dc2626', inputValidator: v => (!v || !v.trim() ? 'Please write a reason' : null) });
      if (!x.isConfirmed) return;
      note = x.value.trim();
    } else {
      const x = await Swal.fire({ icon: 'question', title: 'Approve?', html: r.mode === 'single' ? `${r.request_type} of <b>${r.employee_name}</b> on <b>${fmtDate(r.attendance_date)}</b> (${String(r.time_label || 'time').toLowerCase()} ${r.in_time}) will be marked approved.` : `Attendance for <b>${r.employee_name}</b> on <b>${fmtDate(r.attendance_date)}</b> will be corrected to <b>${r.in_time} - ${r.out_time}</b>.`, showCancelButton: true, confirmButtonText: 'Approve', confirmButtonColor: 'var(--brand)' });
      if (!x.isConfirmed) return;
    }
    setBusy(r.id);
    try {
      const res = await fetch(`${API}/attendance/regularization/${r.id}`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action, note }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      Swal.fire({ icon: 'success', title: d.message, timer: 1500, showConfirmButton: false });
      load();
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); }
    finally { setBusy(''); }
  };

  const pill = (s) => {
    const m = { Pending: ['#fffbeb', '#b45309'], Approved: ['#f0fdf4', '#15803d'], Rejected: ['#fef2f2', '#b91c1c'] }[s] || ['#f1f5f9', '#475569'];
    return <span style={{ background: m[0], color: m[1], padding: '2px 9px', borderRadius: 20, fontSize: 11.5, fontWeight: 700 }}>{s}</span>;
  };
  const all = counts.Pending + counts.Approved + counts.Rejected;

  return (
    <div>
      <style>{`
        .ce-t { width:100%; border-collapse:collapse; }
        .ce-t th { background:#f8fafc; color:#64748b; font-weight:700; text-transform:uppercase; font-size:.68rem; letter-spacing:.4px; padding:9px 12px; border-bottom:1px solid var(--brand-soft-2); text-align:left; white-space:nowrap; }
        .ce-t td { padding:10px 12px; font-size:.82rem; color:#334155; border-bottom:1px solid #f4f6fa; vertical-align:middle; }
        .ce-mh td { background:var(--brand-tint); font-weight:700; color:#0f172a; font-size:.82rem; border-top:1px solid var(--brand-soft-2); }
        .ce-card { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; overflow:hidden; }
        .ce-chg { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
        .ce-from { color:#94a3b8; } .ce-to { font-weight:700; color:#0f172a; }
        .ce-arrow { color:#94a3b8; }
        .ce-act { display:flex; gap:6px; }
        .ce-ok, .ce-no { height:30px; padding:0 12px; border-radius:7px; font-size:.78rem; font-weight:600; cursor:pointer; border:1px solid; background:#fff; }
        .ce-ok { color:#fff; background:var(--brand); border-color:var(--brand); } .ce-ok:hover:not(:disabled) { background:var(--brand-dark); }
        .ce-no { color:#b91c1c; border-color:#fecaca; } .ce-no:hover:not(:disabled) { background:#fef2f2; }
        .ce-ok:disabled, .ce-no:disabled { opacity:.6; cursor:not-allowed; }
        .ce-back { background:none; border:none; color:var(--brand); font-weight:600; font-size:.85rem; cursor:pointer; padding:0; font-family:inherit; margin-bottom:6px; }
        .ce-back:hover { text-decoration:underline; }
        .ce-date { font-weight:600; color:#0f172a; } .ce-date div { font-size:.7rem; color:#94a3b8; font-weight:500; }
        html[data-theme="dark"] .ce-card { background:var(--d-surface); border-color:var(--d-line); }
        html[data-theme="dark"] .ce-t th { background:var(--d-surface-2); color:var(--d-ink-3); border-bottom-color:var(--d-line); }
        html[data-theme="dark"] .ce-t td { color:var(--d-ink-2); border-bottom-color:var(--d-line); }
        html[data-theme="dark"] .ce-date { color:var(--d-ink); }
        html[data-theme="dark"] .ce-from { color:var(--d-ink-3); }
        html[data-theme="dark"] .ce-ok { color:#fff; }
        html[data-theme="dark"] .ce-no { background:transparent; color:#f87171; border-color:rgba(248,113,113,.4); }
        html[data-theme="dark"] .ce-no:hover:not(:disabled) { background:rgba(248,113,113,.12); }
        html[data-theme="dark"] .ce-mh td { background:var(--d-surface-2); color:var(--d-ink); border-top-color:var(--d-line); }
        html[data-theme="dark"] .ce-to { color:var(--d-ink); }
      `}</style>
      <div className="ph">
        <div>
          <button type="button" className="ce-back" onClick={() => navigate('/attendance/corrections')}>&larr; All employees</button>
          <h1>{name} <span style={{ color: '#94a3b8', fontWeight: 500, fontSize: '1rem' }}>({code})</span></h1>
          <p>What this employee asked to correct. Approving a missed punch fixes that day&apos;s attendance straight away.</p>
        </div>
      </div>

      <div className="tabs-bar">
        <Tabs id="corr-emp-tabs" value={tab} onChange={setTab} tabs={[
          { id: 'Pending', label: <>Pending ({counts.Pending})</> },
          { id: 'Approved', label: <>Approved ({counts.Approved})</> },
          { id: 'Rejected', label: <>Rejected ({counts.Rejected})</> },
          { id: 'All', label: <>All ({all})</> },
        ]} />
      </div>

      <div className="filters">
        <select value={month} onChange={e => setMonth(e.target.value)} aria-label="Month">
          <option value="">All months</option>
          {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
        <button className="btn-reset" onClick={() => { setMonth(''); }}>Reset</button>
      </div>

      {err && <div style={{ margin: '0 0 12px', padding: '10px 14px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13 }}>{err}</div>}
      <div className="ce-card">
        <div style={{ overflowX: 'auto' }}>
          <table className="ce-t">
            <thead>
              <tr><th style={{ width: 40 }}>#</th><th>Date</th><th>What to correct</th><th>Reason</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="6" style={{ textAlign: 'center', padding: 26, color: '#94a3b8' }}>Loading...</td></tr>
              ) : groups.length === 0 ? (
                <tr><td colSpan="6" style={{ textAlign: 'center', padding: 30, color: '#94a3b8' }}>No {tab === 'All' ? '' : tab.toLowerCase() + ' '}correction requests{month ? ' for this month' : ''}.</td></tr>
              ) : groups.map(([ym, list]) => (
                <React.Fragment key={ym}>
                  <tr className="ce-mh"><td colSpan="6">{monthLabel(ym)} <span style={{ color: '#94a3b8', fontWeight: 500 }}>&middot; {list.length} request{list.length > 1 ? 's' : ''}{list.filter(x => x.status === 'Pending').length ? ` · ${list.filter(x => x.status === 'Pending').length} pending` : ''}</span></td></tr>
                  {list.map(r => {
                    const st = r.cur_status ? sm.find('attendance', r.cur_status) : null;
                    return (
                      <tr key={r.id}>
                        <td style={{ color: '#94a3b8' }}>{numberOf.get(r.id)}</td>
                        <td className="ce-date" style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.attendance_date)}<div>{dayName(r.attendance_date)}</div></td>
                        <td><CorrectionChange r={r} rules={rules} />{st && <div style={{ fontSize: '.7rem', marginTop: 3, opacity: .8 }}>Day now: <span style={pillStyle(st.color)}>{st.label}</span></div>}</td>
                        <td style={{ maxWidth: 280 }}>{r.reason}{r.review_note && <div style={{ fontSize: '.7rem', color: '#94a3b8' }}>Note: {r.review_note}</div>}</td>
                        <td>{pill(r.status)}</td>
                        <td>
                          {r.status === 'Pending' && r.awaiting === 'MANAGER' && r.can_act === false ? (
                            <span style={{ fontSize: '.74rem', color: '#b45309', fontWeight: 600 }}>With manager{r.manager_name ? ` (${r.manager_name})` : ''}</span>
                          ) : r.status === 'Pending' && r.can_act === false ? (
                            <span style={{ fontSize: '.74rem', color: '#b45309', fontWeight: 600 }}>With {r.step_with || 'the approver'}</span>
                          ) : r.status === 'Pending' ? (
                            <div className="ce-act">
                              <button className="ce-ok" disabled={busy === r.id} onClick={() => decide(r, 'approve')}>Approve</button>
                              <button className="ce-no" disabled={busy === r.id} onClick={() => decide(r, 'reject')}>Reject</button>
                          {r.can_escalate && <button className="ce-no" style={{ background: '#eef2ff', color: '#3730a3', borderColor: '#c7d2fe' }} disabled={busy === r.id} onClick={() => sendUp(r)}>Send to HR</button>}
                            </div>
                          ) : <span style={{ fontSize: '.72rem', color: '#94a3b8' }}>{r.reviewed_by || ''}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

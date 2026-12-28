import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import Swal from 'sweetalert2';
import Pagination from '../shared/Pagination';
import useStatusMaster, { pillStyle } from '../shared/useStatusMaster';
import { Tabs } from '@/lib/ui-motion';
import CorrectionChange, { fmtWhen } from './CorrectionChange';

const API = '/api';
import useLiveRefresh from '@/lib/live';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const monthLabel = (ym) => { const [y, m] = String(ym).split('-').map(Number); return y && m ? new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : ym; };
const fmtDate = (d) => { try { return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return d; } };

// HR side of "I forgot to punch": employees raise a request from their portal; approving it fixes
// that day's attendance (times, hours, status) straight away.
export default function AttendanceCorrections() {
  const sm = useStatusMaster();
  const navigate = useNavigate();
  const [tab, setTab] = useState('Pending');
  const [rows, setRows] = useState([]);
  const [counts, setCounts] = useState({});
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState('');
  // the requests by employee (default) or as one list; by month and by employee
  const [view, setView] = useState('employee');
  const [month, setMonth] = useState('');   // YYYY-MM, '' = every month
  const [empCode, setEmpCode] = useState('');
  const [months, setMonths] = useState([]);
  const [people, setPeople] = useState([]);
  const [loadErr, setLoadErr] = useState('');
  const can = (p) => { try { return sessionStorage.getItem('role') === 'ADMIN' || JSON.parse(sessionStorage.getItem('permissions') || '{}')[p] === true; } catch { return false; } };
  const [rules, setRules] = useState(null);       // Full / Half day hours, to show what a corrected day becomes
  const [unlocks, setUnlocks] = useState([]);     // months HR re-opened after their cut-off
  const loadUnlocks = useCallback(() => {
    fetch(`${API}/attendance/correction-unlocks`, { headers: auth() }).then(r => r.json()).then(d => setUnlocks((d.unlocks || []).filter(u => u.active))).catch(() => {});
  }, []);
  useEffect(() => {
    fetch(`${API}/my-attendance/correction-window`, { headers: auth() }).then(r => r.json()).then(d => setRules(d.full_day_hours ? d : null)).catch(() => {});
    loadUnlocks();
  }, [loadUnlocks]);
  // HR re-opens a month whose correction time is over: for everybody or for one employee, until a date and time
  const reopen = async () => {
    let emps = [];
    try { const r = await fetch(`${API}/employee/management`, { headers: auth() }); const d = await r.json(); emps = Array.isArray(d) ? d : []; } catch { /* the list stays empty: everybody only */ }
    const now = new Date(); const pm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const p2 = (n) => String(n).padStart(2, '0');
    const until = new Date(now.getTime() + 2 * 86400000);
    const x = await Swal.fire({
      title: 'Re-open corrections', confirmButtonText: 'Re-open', showCancelButton: true, confirmButtonColor: 'var(--brand)', focusConfirm: false,
      html: `<div style="text-align:left;font-size:13px"><label>Month</label><input id="ro-m" type="month" class="swal2-input" style="margin:4px 0 10px;width:100%" value="${pm.getFullYear()}-${p2(pm.getMonth() + 1)}">`
        + `<label>For</label><select id="ro-e" class="swal2-select" style="margin:4px 0 10px;width:100%"><option value="">All employees</option>${emps.map(e => `<option value="${String(e.emp_code).replace(/"/g, '')}">${String(e.full_name || '').replace(/</g, '')} (${String(e.emp_code).replace(/</g, '')})</option>`).join('')}</select>`
        + `<label>Open until</label><input id="ro-u" type="datetime-local" class="swal2-input" style="margin:4px 0 10px;width:100%" value="${until.getFullYear()}-${p2(until.getMonth() + 1)}-${p2(until.getDate())}T20:00">`
        + `<label>Note (optional)</label><input id="ro-n" class="swal2-input" style="margin:4px 0 0;width:100%" maxlength="200"></div>`,
      preConfirm: () => ({ ym: document.getElementById('ro-m').value, emp_code: document.getElementById('ro-e').value, until_at: document.getElementById('ro-u').value, note: document.getElementById('ro-n').value }),
    });
    if (!x.isConfirmed) return;
    try {
      const res = await fetch(`${API}/attendance/correction-unlocks`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(x.value) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      Swal.fire({ icon: 'success', title: d.message, timer: 1500, showConfirmButton: false });
      loadUnlocks();
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); }
  };
  const closeAgain = async (id) => {
    await fetch(`${API}/attendance/correction-unlocks?id=${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth() });
    loadUnlocks();
  };
  const ready = useRef(false);

  const load = useCallback((p = page, o = {}) => {
    if (!o.silent) setLoading(true);
    const st = o.status !== undefined ? o.status : tab;
    const q = o.search !== undefined ? o.search : search;
    const vw = o.view !== undefined ? o.view : view;
    const mo = o.month !== undefined ? o.month : month;
    const ec = o.empCode !== undefined ? o.empCode : empCode;
    const params = new URLSearchParams({ page: vw === 'employee' ? 1 : p, per_page: vw === 'employee' ? 500 : (o.perPage || pageSize) });
    if (mo) params.set('month', mo);
    const byEmp = vw === 'employee';
    if (ec) params.set('emp_code', ec);
    if (st && st !== 'All' && !byEmp) params.set('status', st);
    if (q.trim()) params.set('search', q.trim());
    fetch(`${API}/attendance/regularization?${params}`, { headers: auth() })
      .then(r => r.json())
      .then(d => { setLoadErr(d.requests ? '' : (d.detail || 'The requests could not be loaded.')); setRows(d.requests || []); setTotal(d.total || 0); setCounts(d.counts || {}); setPage(d.page || 1); setMonths(d.months || []); setPeople(d.people || []); })
      .catch(() => { setLoadErr('The requests could not be loaded. Check the connection and press Reset.'); setRows([]); setTotal(0); })
      .finally(() => setLoading(false));
  }, [page, tab, search, pageSize, view, month, empCode]);

  useEffect(() => { load(1); }, []);
  useLiveRefresh(() => load(page, { silent: true }));
  useEffect(() => {
    if (!ready.current) { ready.current = true; return; }
    const t = setTimeout(() => load(1, { search }), 350);
    return () => clearTimeout(t);
  }, [search]);

  const sendUp = async (r) => {
    const x = await Swal.fire({ icon: 'question', title: 'Send to the Admin?', text: 'The Admin will decide this request. You can add a short note for the Admin.', input: 'text', inputPlaceholder: 'Note (optional)', showCancelButton: true, confirmButtonText: 'Send to Admin' });
    if (!x.isConfirmed) return;
    setBusy(r.id);
    try {
      const res = await fetch(`${API}/approvals/escalate`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'regularization', id: r.id, note: (x.value || '').trim() }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      Swal.fire({ icon: 'success', title: d.message, timer: 1500, showConfirmButton: false });
      load(typeof page === 'undefined' ? 1 : page);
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
      load(page);
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); }
    finally { setBusy(''); }
  };

  const pill = (s) => {
    const m = { Pending: ['#fffbeb', '#b45309'], Approved: ['#f0fdf4', '#15803d'], Rejected: ['#fef2f2', '#b91c1c'] }[s] || ['#f1f5f9', '#475569'];
    return <span style={{ background: m[0], color: m[1], padding: '2px 9px', borderRadius: 20, fontSize: 11.5, fontWeight: 700 }}>{s}</span>;
  };
  const all = (counts.Pending || 0) + (counts.Approved || 0) + (counts.Rejected || 0);

  // one line for each employee (what is asked from HR); the open tab keeps the people who have a request of that status. A press opens the employee's own page.
  const summary = (() => {
    const g = new Map();
    rows.forEach(r => {
      const k = r.emp_code || r.employee_name || '-';
      const x = g.get(k) || { code: r.emp_code, name: r.employee_name || '-', Pending: 0, Approved: 0, Rejected: 0, total: 0, months: new Set(), latest: '' };
      x[r.status] = (x[r.status] || 0) + 1; x.total++; x.months.add(String(r.attendance_date).slice(0, 7));
      if (String(r.attendance_date) > x.latest) x.latest = String(r.attendance_date);
      g.set(k, x);
    });
    return [...g.values()].filter(x => tab === 'All' || x[tab] > 0).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  })();

  // by employee: the requests of one person together (name, how many, how many wait), newest day first; the month of each day is on its row
  const items = (() => {
    if (view !== 'employee') return rows.map((r, i) => ({ r, n: (page - 1) * pageSize + i + 1 }));
    const g = new Map();
    rows.forEach(r => { const k = r.emp_code || r.employee_name || '-'; if (!g.has(k)) g.set(k, []); g.get(k).push(r); });
    const out = []; let n = 0;
    [...g.values()].sort((a, b) => String(a[0].employee_name || '').localeCompare(String(b[0].employee_name || ''))).forEach(list => {
      list.sort((a, b) => String(b.attendance_date).localeCompare(String(a.attendance_date)));
      out.push({ head: true, key: 'h' + list[0].emp_code, name: list[0].employee_name || '-', code: list[0].emp_code, n: list.length, pending: list.filter(x => x.status === 'Pending').length });
      list.forEach(r => out.push({ r, n: ++n }));
    });
    return out;
  })();

  return (
    <div>
      <style>{`
        .ac-emp:hover td { background:var(--brand-tint); }
        html[data-theme="dark"] .ac-emp:hover td { background:var(--d-surface-2); }
        .ac-gh td { background:var(--brand-tint); font-weight:700; color:#0f172a; font-size:.82rem; border-top:1px solid var(--brand-soft-2); }
        html[data-theme="dark"] .ac-gh td { background:var(--d-surface-2); color:var(--d-ink); border-top-color:var(--d-line); }
        .ac-mo { display:block; font-size:.68rem; color:#94a3b8; font-weight:600; margin-top:1px; }
        .ac-t { width:100%; border-collapse:collapse; }
        .ac-t th { background:#f8fafc; color:#64748b; font-weight:700; text-transform:uppercase; font-size:.68rem; letter-spacing:.4px; padding:9px 12px; border-bottom:1px solid var(--brand-soft-2); text-align:left; white-space:nowrap; }
        .ac-t td { padding:11px 12px; font-size:.82rem; color:#334155; border-bottom:1px solid var(--brand-tint); vertical-align:top; }
        .ac-t tbody tr:not(.ac-gh):hover td { background:#fbf8f5; }
        html[data-theme="dark"] .ac-t td { border-bottom-color:var(--d-line); color:var(--d-ink-2, #cbd5e1); }
        html[data-theme="dark"] .ac-t tbody tr:not(.ac-gh):hover td { background:var(--d-surface-2); }
        .ac-t th:first-child, .ac-t td:first-child { width:40px; text-align:center; }
        .ac-who { font-weight:600; color:#0f172a; white-space:nowrap; } .ac-who small { display:block; font-size:.7rem; color:#94a3b8; font-weight:500; }
        html[data-theme="dark"] .ac-who { color:var(--d-ink); }
        .ac-dt { white-space:nowrap; font-weight:600; } .ac-dt small { display:block; font-size:.7rem; color:#94a3b8; font-weight:500; }
        .ac-rs { min-width:150px; max-width:260px; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; line-height:1.35; }
        .ac-act { display:flex; gap:6px; flex-wrap:nowrap; }
        .ac-ok, .ac-no { height:30px; padding:0 12px; border-radius:7px; font-size:.78rem; font-weight:600; cursor:pointer; border:1px solid; background:#fff; }
        .ac-ok { color:#fff; background:var(--brand); border-color:var(--brand); } .ac-ok:hover:not(:disabled) { background:var(--brand-dark); }
        .ac-no { color:#b91c1c; border-color:#fecaca; } .ac-no:hover:not(:disabled) { background:#fef2f2; }
        .ac-ok:disabled, .ac-no:disabled { opacity:.6; cursor:not-allowed; }
        .ac-card { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; overflow:hidden; }
      `}</style>
      <div className="ph">
        <div>
          <h1>Attendance Corrections</h1>
          <p>Missed-punch and late-coming requests. The reporting manager approves first, then it comes here for HR. Approving a missed punch fixes that day&apos;s attendance straight away.</p>
        </div>
        {can('reopen_corrections') && <button className="btn-o" onClick={reopen} title="Employees can ask for corrections of a month only until its last day at the set time. Re-open a month for everybody or for one employee.">Re-open a month</button>}
      </div>
      {unlocks.length > 0 && (
        <div className="ac-card" style={{ padding: '8px 14px', marginBottom: 10, fontSize: '.8rem' }}>
          <b>Re-opened for corrections</b>
          {unlocks.map(u => (
            <div key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0' }}>
              <span>{monthLabel(u.ym)} &middot; {u.employee_name} &middot; until {fmtWhen(u.until_at)}{u.note ? ` · ${u.note}` : ''}</span>
              {can('reopen_corrections') && <button className="ac-no" style={{ height: 24, padding: '0 9px' }} onClick={() => closeAgain(u.id)}>Close now</button>}
            </div>
          ))}
        </div>
      )}

      <div className="tabs-bar">
        <Tabs id="corr-tabs" value={tab} onChange={v => { setTab(v); setPage(1); load(1, { status: v }); }} tabs={[
          { id: 'Pending', label: <>Pending ({counts.Pending || 0})</> },
          { id: 'Approved', label: <>Approved ({counts.Approved || 0})</> },
          { id: 'Rejected', label: <>Rejected ({counts.Rejected || 0})</> },
          { id: 'All', label: <>All ({all})</> },
        ]} />
      </div>

      <div className="filters">
        <div className="f-search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
          <input type="text" placeholder="Search by employee name or code..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <select value={month} onChange={e => { setMonth(e.target.value); setEmpCode(''); setPage(1); load(1, { month: e.target.value, empCode: '' }); }} aria-label="Month">
          <option value="">All months</option>
          {months.map(m => <option key={m.ym} value={m.ym}>{monthLabel(m.ym)} ({m.n}{m.pending ? `, ${m.pending} pending` : ''})</option>)}
        </select>
        <select value={empCode} onChange={e => { setEmpCode(e.target.value); setPage(1); load(1, { empCode: e.target.value }); }} aria-label="Employee">
          <option value="">All employees</option>
          {people.map(pp => <option key={pp.emp_code} value={pp.emp_code}>{pp.name} ({pp.n})</option>)}
        </select>
        <select value={view} onChange={e => { setView(e.target.value); setPage(1); load(1, { view: e.target.value }); }} aria-label="View">
          <option value="employee">Group by employee</option>
          <option value="list">One list</option>
        </select>
        <button className="btn-reset" onClick={() => { setSearch(''); setMonth(''); setEmpCode(''); load(1, { search: '', month: '', empCode: '' }); }}>Reset</button>
      </div>

      {loadErr && <div style={{ margin: '0 0 12px', padding: '10px 14px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 13 }}>{loadErr}</div>}
      <div className="ac-card">
        <div style={{ overflowX: 'auto' }}>
          {view === 'employee' ? (
            <table className="ac-t">
              <thead>
                <tr><th style={{ width: 40 }}>#</th><th>Employee</th><th style={{ textAlign: 'center' }}>Pending</th><th style={{ textAlign: 'center' }}>Approved</th><th style={{ textAlign: 'center' }}>Rejected</th><th>Months</th><th>Latest day</th><th></th></tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan="8" style={{ textAlign: 'center', padding: 26, color: '#94a3b8' }}>Loading...</td></tr>
                ) : summary.length === 0 ? (
                  <tr><td colSpan="8" style={{ textAlign: 'center', padding: 30, color: '#94a3b8' }}>No {tab === 'All' ? '' : tab.toLowerCase() + ' '}correction requests.</td></tr>
                ) : summary.map((x, i) => (
                  <tr key={x.code || x.name} onClick={() => navigate('/attendance/corrections/' + encodeURIComponent(x.code))} style={{ cursor: 'pointer' }} className="ac-emp">
                    <td style={{ color: '#94a3b8' }}>{i + 1}</td>
                    <td style={{ fontWeight: 600, color: '#0f172a' }}>{x.name}<div style={{ fontSize: '.7rem', color: '#94a3b8', fontWeight: 500 }}>{x.code}</div></td>
                    <td style={{ textAlign: 'center' }}>{x.Pending ? <span style={{ background: '#fffbeb', color: '#b45309', padding: '2px 10px', borderRadius: 20, fontWeight: 700, fontSize: 12 }}>{x.Pending}</span> : <span style={{ color: '#cbd5e1' }}>0</span>}</td>
                    <td style={{ textAlign: 'center', color: x.Approved ? '#15803d' : '#cbd5e1', fontWeight: 600 }}>{x.Approved || 0}</td>
                    <td style={{ textAlign: 'center', color: x.Rejected ? '#b91c1c' : '#cbd5e1', fontWeight: 600 }}>{x.Rejected || 0}</td>
                    <td style={{ color: '#64748b' }}>{[...x.months].sort().reverse().map(monthLabel).join(', ')}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(x.latest)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><span style={{ color: 'var(--brand)', fontWeight: 600, fontSize: '.8rem' }}>View corrections &rarr;</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
          <table className="ac-t">
            <thead>
              <tr><th style={{ width: 40 }}>#</th><th>Employee</th><th>Date</th><th>What to correct</th><th>Reason</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="8" style={{ textAlign: 'center', padding: 26, color: '#94a3b8' }}>Loading...</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan="8" style={{ textAlign: 'center', padding: 30, color: '#94a3b8' }}>No {tab === 'All' ? '' : tab.toLowerCase() + ' '}correction requests.</td></tr>
              ) : items.map((it) => {
                if (it.head) return (
                  <tr key={it.key} className="ac-gh"><td colSpan="8">{it.name} <span style={{ color: '#94a3b8', fontWeight: 500 }}>({it.code})</span> &middot; {it.n} request{it.n > 1 ? 's' : ''}{it.pending ? <span style={{ color: '#b45309' }}> &middot; {it.pending} pending</span> : null}</td></tr>
                );
                const r = it.r;
                const st = r.cur_status ? sm.find('attendance', r.cur_status) : null;
                return (
                  <tr key={r.id}>
                    <td style={{ color: '#94a3b8' }}>{it.n}</td>
                    <td className="ac-who">{r.employee_name || '-'}<small>{r.emp_code}</small></td>
                    <td className="ac-dt">{fmtDate(r.attendance_date)}<small>{new Date(r.attendance_date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long' })}</small></td>
                    <td><CorrectionChange r={r} rules={rules} />{st && <div style={{ fontSize: '.7rem', marginTop: 3, opacity: .8 }}>Day now: <span style={pillStyle(st.color)}>{st.label}</span></div>}</td>
                    <td><div className="ac-rs" title={r.reason}>{r.reason}</div>{r.review_note && <div style={{ fontSize: '.7rem', color: '#94a3b8', marginTop: 2 }}>Note: {r.review_note}</div>}</td>
                    <td>{pill(r.status)}</td>
                    <td>
                      {r.status === 'Pending' && r.awaiting === 'MANAGER' && r.can_act === false ? (
                        <span style={{ fontSize: '.74rem', color: '#b45309', fontWeight: 600 }}>With manager{r.manager_name ? ` (${r.manager_name})` : ''}</span>
                      ) : r.status === 'Pending' && r.can_act === false ? (
                            <span style={{ fontSize: '.74rem', color: '#b45309', fontWeight: 600 }}>With {r.step_with || 'the approver'}</span>
                          ) : r.status === 'Pending' ? (
                        <div className="ac-act">
                          <button className="ac-ok" disabled={busy === r.id} onClick={() => decide(r, 'approve')}>Approve</button>
                          <button className="ac-no" disabled={busy === r.id} onClick={() => decide(r, 'reject')}>Reject</button>
                          {r.can_escalate && <button className="ac-no" style={{ background: '#eef2ff', color: '#3730a3', borderColor: '#c7d2fe' }} disabled={busy === r.id} onClick={() => sendUp(r)}>Send to Admin</button>}
                        </div>
                      ) : <span style={{ fontSize: '.72rem', color: '#94a3b8' }}>{r.reviewed_by || ''}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          )}
        </div>
        {view !== 'employee' && <div style={{ padding: '0 14px 12px' }}>
          <Pagination page={page} totalItems={total} pageSize={pageSize} itemLabel="requests" onPageChange={p => load(p)} onPageSizeChange={n => { setPageSize(n); load(1, { perPage: n }); }} />
        </div>}
      </div>
    </div>
  );
}

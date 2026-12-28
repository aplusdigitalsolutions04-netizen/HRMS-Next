import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { appLocale } from '@/lib/app-config-client';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const fmtDate = (d) => { try { return d ? new Date(d + 'T00:00:00').toLocaleDateString(appLocale(), { day: '2-digit', month: 'short', year: 'numeric' }) : '-'; } catch { return d || '-'; } };
const n2 = (v) => (v === null || v === undefined ? '-' : String(Math.round(Number(v) * 100) / 100));
const initials = (s) => String(s || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase();
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const STATUS = { Approved: ['#dcfce7', '#166534'], Pending: ['#fef3c7', '#92400e'], Rejected: ['#fee2e2', '#991b1b'], Cancelled: ['#e2e8f0', '#475569'] };

const CSS = `
.lo { display: grid; grid-template-columns: 330px minmax(0, 1fr); gap: 18px; align-items: start; }
@media (max-width: 900px) { .lo { grid-template-columns: 1fr; } }
.lo-panel { background: #fff; border: 1px solid var(--brand-soft-2); border-radius: 16px; overflow: hidden; }
.lo-list { position: sticky; top: 76px; z-index: 1; max-height: calc(100vh - 96px); display: flex; flex-direction: column; }
@media (max-width: 900px) { .lo-list { position: static; max-height: 420px; } }
.lo-search { padding: 12px; border-bottom: 1px solid var(--brand-soft-2); }
.lo-search input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1.5px solid #e2e8f0; border-radius: 10px; font-size: .88rem; background: #fff; color: #0f172a; }
.lo-scroll { overflow-y: auto; }
.lo-emp { display: flex; align-items: center; gap: 12px; width: 100%; padding: 11px 14px; border: 0; border-bottom: 1px solid #f1f5f9; background: transparent; cursor: pointer; text-align: left; font-family: inherit; }
.lo-emp:hover { background: var(--brand-tint); }
.lo-emp.on { background: var(--brand-soft, #fdf1e7); box-shadow: inset 3px 0 0 var(--brand, #c2410c); }
.lo-av { width: 38px; height: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: .8rem; color: #fff; background: linear-gradient(135deg, var(--brand, #c2410c), var(--brand-mid, #ea580c)); flex: none; }
.lo-av.big { width: 64px; height: 64px; font-size: 1.2rem; }
.lo-nm { font-weight: 600; color: #0f172a; font-size: .9rem; line-height: 1.2; }
.lo-sub { font-size: .74rem; color: #94a3b8; }
.lo-chip { margin-left: auto; font-size: .72rem; font-weight: 700; padding: 3px 9px; border-radius: 20px; background: #dcfce7; color: #166534; white-space: nowrap; }
.lo-chip.warn { background: #fef3c7; color: #92400e; }
.lo-chip.none { background: #f1f5f9; color: #94a3b8; }
.lo-head { display: flex; align-items: center; gap: 16px; padding: 20px; flex-wrap: wrap; }
.lo-head h2 { margin: 0; font-size: 1.25rem; color: #0f172a; }
.lo-head p { margin: 3px 0 0; color: #64748b; font-size: .84rem; }
.lo-btn { margin-left: auto; padding: 9px 16px; border-radius: 10px; border: 1.5px solid var(--brand-line, #e2e8f0); background: #fff; color: var(--brand-dark, #9a3412); font-weight: 600; font-size: .84rem; cursor: pointer; font-family: inherit; }
.lo-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-top: 14px; }
.lo-card { background: #fff; border: 1px solid var(--brand-soft-2); border-radius: 16px; padding: 16px 18px; }
.lo-card .t { display: flex; align-items: center; gap: 8px; font-size: .74rem; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: #64748b; }
.lo-card .dot { width: 9px; height: 9px; border-radius: 50%; }
.lo-card .big { font-family: 'Outfit', sans-serif; font-size: 2rem; font-weight: 700; color: #0f172a; line-height: 1.1; margin-top: 8px; }
.lo-card .big small { font-size: .85rem; font-weight: 600; color: #94a3b8; margin-left: 4px; }
.lo-card .hint { font-size: .76rem; color: #94a3b8; margin-top: 4px; }
.lo-bar { height: 8px; border-radius: 8px; background: #f1f5f9; margin-top: 12px; overflow: hidden; }
.lo-bar i { display: block; height: 100%; border-radius: 8px; background: linear-gradient(90deg, #22c55e, #16a34a); }
.lo-sec { margin: 22px 2px 10px; font-size: .78rem; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: #64748b; }
.lo-months { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 8px; }
@media (max-width: 1100px) { .lo-months { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
.lo-m { text-align: center; border: 1px solid var(--brand-soft-2); border-radius: 12px; padding: 9px 4px; background: #fff; }
.lo-m b { display: block; font-size: .72rem; color: #64748b; }
.lo-m span { display: block; font-size: .78rem; margin-top: 4px; font-weight: 700; color: #16a34a; min-height: 1em; }
.lo-m em { display: block; font-style: normal; font-size: .7rem; font-weight: 700; color: #dc2626; min-height: 1em; }
.lo-m.cur { border-color: var(--brand, #c2410c); }
.lo-req { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid #f1f5f9; flex-wrap: wrap; }
.lo-req:last-child { border-bottom: 0; }
.lo-pill { display: inline-block; padding: 2px 10px; border-radius: 20px; font-weight: 700; font-size: .72rem; }
.lo-empty { padding: 60px 20px; text-align: center; color: #94a3b8; }
html[data-theme="dark"] .lo-panel, html[data-theme="dark"] .lo-card, html[data-theme="dark"] .lo-m { background: var(--d-surface); border-color: var(--d-line); }
html[data-theme="dark"] .lo-search, html[data-theme="dark"] .lo-emp { border-color: var(--d-line); }
html[data-theme="dark"] .lo-search input { background: var(--d-surface-2); border-color: var(--d-line); color: var(--d-ink); }
html[data-theme="dark"] .lo-emp:hover { background: var(--d-surface-2); }
html[data-theme="dark"] .lo-emp.on { background: var(--d-surface-2); }
html[data-theme="dark"] .lo-nm, html[data-theme="dark"] .lo-head h2, html[data-theme="dark"] .lo-card .big { color: var(--d-ink); }
html[data-theme="dark"] .lo-bar { background: var(--d-surface-2); }
html[data-theme="dark"] .lo-btn { background: var(--d-surface-2); border-color: var(--d-line); color: var(--d-ink); }
html[data-theme="dark"] .lo-req { border-color: var(--d-line); }
html[data-theme="dark"] .lo-chip.none { background: var(--d-surface-2); }
`;

// Leave Overview: the people on the left; press a name and that person's leave year opens as cards on the right.
export default function LeaveOverview() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState('');
  const [detail, setDetail] = useState(null);

  useEffect(() => {
    fetch(`${API}/leave/overview`, { headers: auth() })
      .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.detail || 'Failed to load'); return d; })
      .then(d => { setData(d); if (d.rows && d.rows[0]) setSel(d.rows[0].emp_code); }).catch(e => setErr(e.message));
  }, []);
  useEffect(() => {
    if (!sel) return;
    setDetail(null);
    fetch(`${API}/leave/overview?emp_code=${encodeURIComponent(sel)}`, { headers: auth() }).then(r => r.json()).then(setDetail).catch(() => setDetail({ months: {}, requests: [] }));
  }, [sel]);

  const rows = data?.rows || [];
  const filtered = useMemo(() => { const q = search.trim().toLowerCase(); return q ? rows.filter(r => `${r.name} ${r.emp_code}`.toLowerCase().includes(q)) : rows; }, [rows, search]);
  const cur = rows.find(r => r.emp_code === sel);

  // the 12 months of the leave year, in order
  const yearMonths = useMemo(() => {
    if (!data) return [];
    const [y, m] = data.from.split('-').map(Number); const out = [];
    for (let i = 0; i < 12; i++) { const mm = m - 1 + i; out.push({ y: y + Math.floor(mm / 12), m: (mm % 12) + 1 }); }
    return out;
  }, [data]);
  const thisYm = data ? data.to.slice(0, 7) : '';

  const allowed = cur && cur.cl_left !== null && cur.cl_left !== undefined ? Number(cur.cl_used) + Number(cur.cl_left) : null;
  const pct = allowed ? Math.min(100, Math.max(0, (Number(cur.cl_used) / allowed) * 100)) : 0;

  return (
    <div>
      <style>{CSS}</style>
      <div style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0, fontSize: '1.4rem' }}>Leave Overview</h1>
        <p style={{ margin: '4px 0 0', color: '#64748b', fontSize: 13.5 }}>
          Press a name to see that person's leave{data ? ` for ${data.year_label} (till ${fmtDate(data.to)})` : ''}: Casual Leave, Earned Leave, unpaid leave and requests.
        </p>
      </div>
      {err && <div style={{ padding: '10px 14px', borderRadius: 10, background: '#fef2f2', color: '#dc2626', marginBottom: 12 }}>{err}</div>}
      <div className="lo">
        <div className="lo-panel lo-list">
          <div className="lo-search"><input placeholder={`Search ${rows.length || ''} employees...`} value={search} onChange={e => setSearch(e.target.value)} /></div>
          <div className="lo-scroll">
            {!data && !err ? <div className="lo-empty">Loading...</div> : filtered.length === 0 ? <div className="lo-empty">No employees found.</div> : filtered.map(r => (
              <button key={r.emp_code} className={`lo-emp${r.emp_code === sel ? ' on' : ''}`} onClick={() => setSel(r.emp_code)}>
                <span className="lo-av">{initials(r.name)}</span>
                <span><div className="lo-nm">{r.name}</div><div className="lo-sub">{r.emp_code}{r.designation ? ` · ${r.designation}` : ''}</div></span>
                {r.cl_left === null || r.cl_left === undefined ? <span className="lo-chip none">{n2(r.cl_used)} CL used</span> : <span className={`lo-chip${Number(r.cl_left) <= 0 ? ' warn' : ''}`}>CL {n2(r.cl_left)} left</span>}
              </button>
            ))}
          </div>
        </div>

        <div>
          {!cur ? <div className="lo-panel lo-empty">Choose an employee on the left.</div> : (<>
            <div className="lo-panel lo-head">
              <span className="lo-av big">{initials(cur.name)}</span>
              <div><h2>{cur.name}</h2><p>{cur.emp_code}{cur.designation ? ` · ${cur.designation}` : ''}</p></div>
              <button className="lo-btn" onClick={() => navigate(`/leave/manage/employee/${encodeURIComponent(cur.emp_code)}`)}>All requests &rarr;</button>
            </div>

            <div className="lo-cards">
              <div className="lo-card">
                <div className="t"><span className="dot" style={{ background: '#22c55e' }} />Casual Leave</div>
                {allowed !== null ? <div className="big">{n2(cur.cl_left)}<small>left</small></div> : <div className="big">{n2(cur.cl_used)}<small>used</small></div>}
                <div className="hint">{allowed !== null ? `${n2(cur.cl_used)} used of ${n2(allowed)} so far` : 'No salary structure, so the balance is not worked out'}</div>
                {allowed !== null && <div className="lo-bar"><i style={{ width: `${pct}%` }} /></div>}
              </div>
              <div className="lo-card">
                <div className="t"><span className="dot" style={{ background: '#6366f1' }} />Earned Leave</div>
                <div className="big">{n2(cur.el_balance)}<small>balance</small></div>
                <div className="hint">Every Extra Work day earns one</div>
              </div>
              <div className="lo-card">
                <div className="t"><span className="dot" style={{ background: '#ef4444' }} />Unpaid Leave</div>
                <div className="big">{n2(cur.upl)}<small>days</small></div>
                <div className="hint">Salary is cut for these days</div>
              </div>
              <div className="lo-card">
                <div className="t"><span className="dot" style={{ background: '#f59e0b' }} />Half days</div>
                <div className="big">{n2(cur.half)}<small>days</small></div>
                <div className="hint">Half a day is paid</div>
              </div>
              <div className="lo-card">
                <div className="t"><span className="dot" style={{ background: '#0ea5e9' }} />Total leave taken</div>
                <div className="big">{n2(cur.leave_taken)}<small>days</small></div>
                <div className="hint">CL + unpaid + half of each half day</div>
              </div>
              <div className="lo-card">
                <div className="t"><span className="dot" style={{ background: '#14b8a6' }} />Work from home</div>
                <div className="big">{n2(cur.wfh)}<small>days</small></div>
                <div className="hint">{cur.pending ? `${cur.pending} request(s) waiting` : 'No request waiting'}</div>
              </div>
            </div>

            <div className="lo-sec">Month by month</div>
            <div className="lo-months">
              {yearMonths.map(({ y, m }) => {
                const k = `${y}-${String(m).padStart(2, '0')}`; const v = detail?.months?.[k];
                return (
                  <div key={k} className={`lo-m${k === thisYm ? ' cur' : ''}`} title={v ? `CL ${n2(v.cl)}, unpaid ${n2(v.upl)}, half days ${n2(v.half)}` : 'No leave'}>
                    <b>{MON[m - 1]}</b>
                    <span>{v && v.cl ? `${n2(v.cl)} CL` : '\u00a0'}</span>
                    <em>{v && v.upl ? `${n2(v.upl)} UPL` : '\u00a0'}</em>
                  </div>
                );
              })}
            </div>

            <div className="lo-sec">Latest requests</div>
            <div className="lo-panel">
              {!detail ? <div className="lo-empty" style={{ padding: 24 }}>Loading...</div> : detail.requests.length === 0 ? <div className="lo-empty" style={{ padding: 24 }}>No leave requests yet.</div> : detail.requests.map((r, i) => {
                const c = STATUS[r.status] || STATUS.Cancelled;
                return (
                  <div className="lo-req" key={i}>
                    <b style={{ minWidth: 120 }}>{r.leave_type}</b>
                    <span style={{ color: '#64748b', fontSize: '.84rem' }}>{r.s === r.e ? fmtDate(r.s) : `${fmtDate(r.s)} - ${fmtDate(r.e)}`}</span>
                    <span style={{ color: '#94a3b8', fontSize: '.8rem' }}>{n2(r.duration)} day{Number(r.duration) === 1 ? '' : 's'}</span>
                    <span className="lo-pill" style={{ marginLeft: 'auto', background: c[0], color: c[1] }}>{r.status}</span>
                  </div>
                );
              })}
            </div>
          </>)}
        </div>
      </div>
    </div>
  );
}

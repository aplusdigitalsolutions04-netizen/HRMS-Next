import React, { useState, useEffect, useCallback } from 'react';
import HomeWidgets from './HomeWidgets';
import MonthCards, { useMonthCards, useClBalance } from './MonthCards';
import useStatusMaster, { pillStyle } from '../../shared/useStatusMaster';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toMins = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? +m[1] * 60 + +m[2] : null; };
const fmtHM = (mins) => (mins === null || mins < 0 ? '--' : `${Math.floor(mins / 60)}h ${pad(Math.round(mins % 60))}m`);

// where an employee goes most often from the home page (keys are the sidebar pages)
const QUICK = [
  { key: 'leave', label: 'Apply for leave', hint: 'Casual, sick and more', path: <><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></> },
  { key: 'wfh', label: 'Work from home', hint: 'Request a WFH day', path: <><rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" /></> },
  { key: 'attendance', label: 'My attendance', hint: 'Records and corrections', path: <><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></> },
  { key: 'payslips', label: 'My payslips', hint: 'View and download', path: <><path d="M6 3h12M6 8h12M6 13l8.5 8M6 13h3M9 13c6.667 0 6.667-10 0-10" /></> },
  { key: 'helpdesk', label: 'Ask HR', hint: 'Raise a question', path: <><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></> },
  { key: 'letters', label: 'My letters', hint: 'Offer, experience, more', path: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></> },
];

// Today's check-in / check-out and the last 7 days. It re-reads by itself every 30 seconds, because
// the server pulls punches from TeamOffice in the background - nothing to click.
function TodayCard({ goTo }) {
  const sm = useStatusMaster();
  const [recs, setRecs] = useState({});
  const [now, setNow] = useState(new Date());

  const read = useCallback(() => {
    const d = new Date();
    const months = [[d.getMonth() + 1, d.getFullYear()]];
    if (d.getDate() < 7) { const pm = new Date(d.getFullYear(), d.getMonth() - 1, 1); months.push([pm.getMonth() + 1, pm.getFullYear()]); }
    Promise.all(months.map(([m, y]) => fetch(`${API}/my-attendance/records?page=1&per_page=31&sort=date&order=desc&month=${m}&year=${y}`, { headers: auth() }).then(r => r.json()).catch(() => ({}))))
      .then(list => {
        const map = {};
        for (const j of list) for (const r of (j.records || [])) if (r.date_str) map[r.date_str] = r;
        setRecs(map);
      });
  }, []);

  useEffect(() => {
    read();
    const tick = () => {
      if (document.hidden) return;
      fetch(`${API}/my-attendance/live`, { method: 'POST', headers: auth() }).catch(() => {}).finally(read);
      setNow(new Date());
    };
    const id = setInterval(tick, 30000);
    const clock = setInterval(() => setNow(new Date()), 60000);
    return () => { clearInterval(id); clearInterval(clock); };
  }, [read]);

  const today = recs[ymd(now)];
  const inM = toMins(today && today.in_time), outM = toMins(today && today.out_time);
  const nowM = now.getHours() * 60 + now.getMinutes();
  const worked = inM === null ? null : (outM !== null ? outM - inM : nowM - inM);
  const st = today ? sm.find('attendance', today.status) : null;
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(now); d.setDate(d.getDate() - (6 - i)); return d; });

  return (
    <div className="emp-card td-card">
      <div className="emp-card-header">
        <h3>Today</h3>
        {st
          ? <span style={pillStyle(st.color)} title={st.description}>{st.label}</span>
          : <span style={pillStyle('#64748b')}>Not checked in yet</span>}
      </div>
      <div className="td-tiles">
        <div className="td-tile"><span>Check-in</span><b>{today && today.in_time ? today.in_time : '--:--'}</b></div>
        <div className="td-tile"><span>Check-out</span><b>{today && today.out_time ? today.out_time : '--:--'}</b></div>
        <div className="td-tile"><span>{outM === null && inM !== null ? 'Working so far' : 'Hours worked'}</span><b>{fmtHM(worked)}</b></div>
      </div>
      <div className="td-week">
        {days.map(d => {
          const r = recs[ymd(d)];
          const s2 = r ? sm.find('attendance', r.status) : null;
          const isToday = ymd(d) === ymd(now);
          return (
            <div key={ymd(d)} className="td-day" title={s2 ? `${d.toDateString()}: ${s2.label}` : d.toDateString()}>
              <div className={`td-dot${isToday ? ' today' : ''}`} style={s2 ? { background: s2.color + '22', color: s2.color, borderColor: s2.color + '66' } : undefined}>{s2 ? s2.code : '-'}</div>
              <span>{d.toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 2)}</span>
            </div>
          );
        })}
      </div>
      {goTo && (
        <div className="td-quick">
          <div className="td-quick-t">Quick actions</div>
          <div className="td-actions">
            {QUICK.map(q => (
              <button key={q.key} type="button" className="td-act" onClick={() => goTo(q.key)}>
                <span className="td-act-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{q.path}</svg></span>
                <span><b>{q.label}</b><small>{q.hint}</small></span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function HolidaysCard() {
  const [list, setList] = useState(null);
  useEffect(() => {
    const y = new Date().getFullYear();
    Promise.all([y, y + 1].map(yy => fetch(`${API}/settings/holidays?year=${yy}`, { headers: auth() }).then(r => r.json()).catch(() => ({}))))
      .then(([a, b]) => {
        const todayStr = ymd(new Date());
        setList([...(a.holidays || []), ...(b.holidays || [])].filter(h => h.holiday_date >= todayStr).slice(0, 4));
      });
  }, []);
  const left = (s) => { const [y, m, d] = s.split('-').map(Number); const n = Math.round((new Date(y, m - 1, d) - new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate())) / 86400000); return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `in ${n} days`; };
  return (
    <div className="emp-card td-card">
      <div className="emp-card-header"><h3>Upcoming Holidays</h3></div>
      {list === null ? null : list.length === 0 ? (
        <div style={{ color: '#94a3b8', fontSize: 13, padding: '14px 0' }}>No upcoming holidays.</div>
      ) : list.map(h => {
        const [y, m, d] = h.holiday_date.split('-').map(Number);
        return (
          <div key={h.holiday_date} className="td-hol">
            <div className="td-hol-d"><b>{pad(d)}</b><span>{new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short' })}</span></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 13.5, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.name}</div>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>{new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long' })}</div>
            </div>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: '#ea580c', whiteSpace: 'nowrap' }}>{left(h.holiday_date)}</span>
          </div>
        );
      })}
    </div>
  );
}

// Days (before today) with one punch only: the check-in is there but the check-out is missing, or the other way round. A day that already has a
// correction request (waiting or approved) is not listed. One press opens the correction form of that day, with the recorded time filled in.
function MissingPunchAlert({ goTo }) {
  const [days, setDays] = useState([]);
  useEffect(() => {
    let alive = true;
    const t = new Date();
    const months = [[t.getMonth() + 1, t.getFullYear()]];
    if (t.getDate() < 8) { const pm = new Date(t.getFullYear(), t.getMonth() - 1, 1); months.push([pm.getMonth() + 1, pm.getFullYear()]); }
    const has = (v) => !!v && v !== '--:--';
    Promise.all([
      ...months.map(([m, y]) => fetch(`${API}/my-attendance/records?page=1&per_page=31&sort=date&order=desc&month=${m}&year=${y}`, { headers: auth() }).then(r => r.json()).catch(() => ({}))),
      fetch(`${API}/attendance/regularization`, { headers: auth() }).then(r => r.json()).catch(() => ({})),
    ]).then(parts => {
      if (!alive) return;
      const reqs = parts[parts.length - 1].requests || [];
      const asked = new Set(reqs.filter(x => x.status === 'Pending' || x.status === 'Approved').map(x => String(x.attendance_date).slice(0, 10)));
      const today = ymd(new Date());
      const list = [];
      parts.slice(0, -1).forEach(j => (j.records || []).forEach(r => {
        const d = r.date_str; if (!d || d >= today || asked.has(d)) return;
        if (has(r.in_time) !== has(r.out_time)) list.push({ date: d, missing: has(r.in_time) ? 'check-out' : 'check-in' });
      }));
      list.sort((a, b) => (a.date < b.date ? 1 : -1));
      setDays(list);
    });
    return () => { alive = false; };
  }, []);
  if (days.length === 0) return null;
  const fmt = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  const open = (d) => { try { sessionStorage.setItem('emp_corr_prefill', d); } catch { /* ignore */ } goTo('attendance'); };
  return (
    <div style={{ margin: '0 0 16px', padding: '12px 16px', borderRadius: 12, background: '#fffbeb', border: '1px solid #fde68a', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#b45309" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
      <div style={{ flex: 1, minWidth: 220, fontSize: 13.5, color: '#78350f', lineHeight: 1.5 }}>
        <b>{days.length === 1 ? 'A punch is missing' : `${days.length} days have a missing punch`}</b>
        {' - '}
        {days.slice(0, 3).map((x, i) => <span key={x.date}>{i > 0 ? ', ' : ''}{fmt(x.date)} ({x.missing})</span>)}
        {days.length > 3 ? ` and ${days.length - 3} more` : ''}. Send a correction request so HR can fix it.
      </div>
      <button type="button" onClick={() => open(days[0].date)} style={{ border: 'none', background: '#b45309', color: '#fff', borderRadius: 8, padding: '8px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>Request correction</button>
    </div>
  );
}

// The cards of the home page in one grid: this month's five numbers, the Casual Leave that can still be taken, the documents and the notifications
function MonthCardsRow({ goTo, docCount, notificationsCount }) {
  const data = useMonthCards();
  const bal = useClBalance();
  const nf = (v) => (Number.isInteger(v) ? v : Number(v).toFixed(1));
  const extra = [];
  if (bal) extra.push({
    label: 'CL Balance', color: '#f97316', value: bal.eligible ? `${nf(bal.available)} Day${bal.available === 1 ? '' : 's'}` : 'Not yet',
    small: bal.eligible ? `${nf(bal.used_year)} taken in ${bal.year}` : `CL starts ${bal.after_months} months after joining`,
    hint: 'Casual Leave you can take now, by the rules HR has set',
  });
  extra.push({ label: 'Documents', color: 'var(--brand-mid)', value: String(docCount ?? 0), small: 'available', hint: 'Your documents', onClick: () => goTo && goTo('documents') });
  extra.push({ label: 'Notifications', color: '#ef4444', value: String(notificationsCount ?? 0), small: 'unread', hint: 'Your notifications', onClick: () => goTo && goTo('notifications') });
  return <MonthCards data={data} extra={extra} />;
}

const homeStyles = `
.td-row { display:grid; grid-template-columns: 3fr 2fr; gap:16px; margin-bottom:20px; }
.td-card { margin-bottom:0 !important; }
.td-tiles { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin:14px 0 16px; }
.td-tile { background:#f8fafc; border:1px solid #eef2f7; border-radius:12px; padding:10px 14px; }
.td-tile span { display:block; font-size:.68rem; font-weight:700; text-transform:uppercase; letter-spacing:.5px; color:#94a3b8; }
.td-tile b { display:block; font-family:'Outfit',sans-serif; font-weight:700; font-size:1.2rem; color:#0f172a; margin-top:2px; }
.td-week { display:flex; justify-content:space-between; gap:6px; border-top:1px solid #f1f5f9; padding-top:12px; }
.td-day { display:flex; flex-direction:column; align-items:center; gap:4px; }
.td-day span { font-size:.68rem; color:#94a3b8; font-weight:600; }
.td-dot { width:34px; height:34px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:.7rem; font-weight:700; background:#f1f5f9; color:#94a3b8; border:1.5px solid #e2e8f0; }
.td-dot.today { box-shadow:0 0 0 3px var(--brand-soft-2); }
.td-quick { border-top:1px solid var(--glass-line, #f1f5f9); margin-top:16px; padding-top:14px; }
.td-quick-t { font-size:.68rem; font-weight:700; text-transform:uppercase; letter-spacing:.5px; color:#94a3b8; margin-bottom:10px; }
.td-actions { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:10px; }
.td-act { display:flex; align-items:center; gap:11px; text-align:left; padding:10px 12px; border-radius:12px; border:1px solid var(--glass-line, #e8edf6); background:color-mix(in srgb, var(--brand, var(--brand-dark)) 7%, transparent); color:var(--ink, #0f172a); cursor:pointer; font-family:inherit; transition:transform .18s ease, box-shadow .18s ease, border-color .18s ease, background .18s ease; }
.td-act:hover { transform:translateY(-2px); border-color:var(--brand-line); background:var(--brand-soft); box-shadow:0 8px 18px -12px rgba(var(--brand-rgb),.45); }
.td-act b { display:block; font-size:.84rem; font-weight:600; }
.td-act small { display:block; font-size:.72rem; color:#94a3b8; margin-top:1px; }
.td-act-ic { width:34px; height:34px; border-radius:10px; flex-shrink:0; display:flex; align-items:center; justify-content:center; background:var(--brand-soft-2); color:var(--brand-dark); transition:transform .18s ease; }
.td-act:hover .td-act-ic { transform:scale(1.08) rotate(-4deg); }
.td-hol { display:flex; align-items:center; gap:12px; padding:9px 0; border-bottom:1px solid #f8fafc; }
.td-hol:last-child { border-bottom:none; }
.td-hol-d { width:44px; text-align:center; border-radius:10px; padding:4px 0 5px; background:#fff7ed; color:#c2410c; border:1px solid #fed7aa; flex-shrink:0; }
.td-hol-d b { display:block; font-family:'Outfit',sans-serif; font-size:1.05rem; line-height:1.1; }
.td-hol-d span { font-size:.6rem; font-weight:700; text-transform:uppercase; letter-spacing:.4px; }
@media (max-width: 900px) { .td-row { grid-template-columns: 1fr; } .td-tiles { grid-template-columns: 1fr 1fr 1fr; } }
`;

const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

export default function DashboardHome({ goTo, greeting, empName, presentDays, totalAttDays, leaveDays, docCount, notificationsCount, monthlyAtt, attMonthIdx, setAttMonthIdx, hasAttData, maxAtt, absentDays }) {
  return (
    <>
      <div className="emp-banner">
        <div className="emp-banner-content">
          <h1>{greeting}, {empName}</h1>
          <p>Have a great day ahead! Here's what's happening with you today.</p>
        </div>
        <div className="emp-banner-waves" />
      </div>

      <MissingPunchAlert goTo={goTo} />
      <MonthCardsRow goTo={goTo} docCount={docCount} notificationsCount={notificationsCount} />

      <style>{homeStyles}</style>
      <div className="td-row">
        <TodayCard goTo={goTo} />
        <HolidaysCard />
      </div>

      <HomeWidgets goTo={goTo} />

      <div className="emp-card" style={{ marginBottom: 28 }}>
        <div className="emp-card-header">
          <h3>Attendance Overview</h3>
          {monthlyAtt.length > 0 && (
            <select value={attMonthIdx} onChange={e => setAttMonthIdx(Number(e.target.value))}>
              {monthlyAtt.map((d, i) => <option key={i} value={i}>{monthNames[d.month - 1]} {d.year}</option>)}
            </select>
          )}
        </div>
        <div className="att-legend">
          <div className="att-legend-item">
            <div className="att-legend-dot" style={{ background: '#10b981' }} />
            <span>Present ({presentDays})</span>
          </div>
          <div className="att-legend-item">
            <div className="att-legend-dot" style={{ background: '#ef4444' }} />
            <span>Absent ({absentDays})</span>
          </div>
          <div className="att-legend-item">
            <div className="att-legend-dot" style={{ background: '#f59e0b' }} />
            <span>Leave ({leaveDays})</span>
          </div>
        </div>
        <div className="att-chart">
          {hasAttData ? monthlyAtt.map((d, i) => {
            const p = Number(d.present), a = Number(d.absent), l = Number(d.leave);
            const ph = (p / maxAtt) * 100;
            const ah = (a / maxAtt) * 100;
            const lh = (l / maxAtt) * 100;
            return (
              <div key={i} className="att-chart-bar-wrap">
                <div className="att-chart-bars">
                  <div className="att-chart-bar" style={{ height: `${ph}%`, background: '#10b981', minHeight: p > 0 ? 4 : 0 }} />
                  <div className="att-chart-bar" style={{ height: `${ah}%`, background: '#ef4444', minHeight: a > 0 ? 4 : 0 }} />
                  <div className="att-chart-bar" style={{ height: `${lh}%`, background: '#f59e0b', minHeight: l > 0 ? 4 : 0 }} />
                </div>
                <span className="att-chart-label">{monthNames[d.month - 1]}</span>
              </div>
            );
          }) : (
            <div style={{ width: '100%', textAlign: 'center', color: '#94a3b8', fontSize: 13, padding: 20 }}>
              No attendance data available yet. HR will upload it.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

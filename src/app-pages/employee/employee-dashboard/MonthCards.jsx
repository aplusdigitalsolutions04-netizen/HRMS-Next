import React, { useState, useEffect } from 'react';
import useStatusMaster from '../../shared/useStatusMaster';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// The numbers of one month for the employee (this month unless month / year are given), read again every minute while the page is open
export function useMonthCards(month, year) {
  const [d, setD] = useState(null);
  useEffect(() => {
    let alive = true;
    const q = month && year ? `?month=${month}&year=${year}` : '';
    const load = () => fetch(`${API}/my-attendance/month-cards${q}`, { headers: auth() }).then(r => r.json()).then(j => { if (alive && j && typeof j.cl === 'number') setD(j); }).catch(() => {});
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, 60000);
    return () => { alive = false; clearInterval(id); };
  }, [month, year]);
  return d;
}

// Casual Leave the employee can still take now, with what was taken this month and this year
export function useClBalance() {
  const [b, setB] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch(`${API}/my-attendance/cl-balance`, { headers: auth() }).then(r => r.json()).then(j => { if (alive && j && typeof j.available === 'number') setB(j); }).catch(() => {});
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, 60000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return b;
}

const num = (v) => (Number.isInteger(v) ? v : Number(v).toFixed(1));

// Casual Leave, Unpaid Leave, Weekly Off, Work From Home and the days present out of the working days (days of the month - weekly offs - holidays).
// The colours are the ones of the Status Master, so they match the attendance pages. `extra` adds more cards to the same grid.
export default function MonthCards({ data, extra = [] }) {
  const sm = useStatusMaster();
  if (!data) return null;
  const col = (code, fb) => (sm.find('attendance', code) || {}).color || fb;
  const label = `${monthNames[data.month - 1]} ${data.year}`;
  const cards = [
    { label: 'Casual Leave', value: `${num(data.cl)} Days`, color: col('CL', '#f97316'), small: label, hint: 'Casual Leave taken' },
    { label: 'Unpaid Leave', value: `${num(data.upl)} Days`, color: col('UPL', '#dc2626'), small: label, hint: 'Unpaid Leave taken' },
    { label: 'Weekly Off', value: `${num(data.week_off)} Days`, color: col('WO', '#4f46e5'), small: label, hint: 'Weekly off days of the month' },
    { label: 'Work From Home', value: `${num(data.wfh)} Days`, color: col('WFH', '#0891b2'), small: label, hint: 'Work From Home days' },
    { label: 'Total Present', value: `${num(data.present)} / ${data.working_days}`, color: col('P', '#16a34a'), small: label, hint: `Days present (WFH included) of ${data.working_days} working days (days - weekly offs - holidays)` },
    ...extra,
  ];
  return (
    <>
      <style>{`
.td-month { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:14px; margin:0 0 20px; }
.td-mcard { background:#fff; border:1px solid #eef2f7; border-top:3px solid #94a3b8; border-radius:14px; padding:12px 16px; text-align:left; font-family:inherit; }
.td-mcard.click { cursor:pointer; } .td-mcard.click:hover { box-shadow:0 8px 18px -12px rgba(var(--brand-rgb),.45); transform:translateY(-1px); }
.td-mcard span { display:block; font-size:.7rem; font-weight:700; text-transform:uppercase; letter-spacing:.5px; }
.td-mcard b { display:block; font-family:'Outfit',sans-serif; font-weight:700; font-size:1.35rem; color:#0f172a; margin-top:4px; }
.td-mcard small { display:block; font-size:.7rem; color:#94a3b8; margin-top:2px; }
html[data-theme="dark"] .td-mcard { background:var(--d-surface); border-color:var(--d-line); }
html[data-theme="dark"] .td-mcard b { color:var(--d-ink); }
@media (max-width: 600px) { .td-month { grid-template-columns:repeat(2,1fr); gap:10px; } }
      `}</style>
      <div className="td-month">
        {cards.map(c => {
          const Tag = c.onClick ? 'button' : 'div';
          return (
            <Tag key={c.label} className={`td-mcard${c.onClick ? ' click' : ''}`} style={{ borderTopColor: c.color }} title={c.hint} onClick={c.onClick} type={c.onClick ? 'button' : undefined}>
              <span style={{ color: c.color }}>{c.label}</span>
              <b>{c.value}</b>
              <small>{c.small}</small>
            </Tag>
          );
        })}
      </div>
    </>
  );
}

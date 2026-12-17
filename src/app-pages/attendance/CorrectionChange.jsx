import React from 'react';

const hm = (t) => (t && String(t) !== '--:--' ? String(t).slice(0, 5) : '');
const mins = (t) => { const s = hm(t); if (!s) return null; const [h, m] = s.split(':').map(Number); return h * 60 + m; };

// '2026-12-31T20:00' -> '31 Dec 2026, 8:00 pm'
export function fmtWhen(s) {
  const d = new Date(String(s));
  return isNaN(d.getTime()) ? String(s || '') : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
}

// What a day of this many hours counts as, by HR's rule (Attendance Settings: Full day hours, Half day hours).
//   rules { full_day_hours, half_day_hours } from /my-attendance/correction-window
export function dayKind(hours, rules) {
  if (!rules) return null;
  hours = Number(hours) || 0;
  if (hours + 1e-9 >= rules.full_day_hours) return ['Full day', '#15803d'];
  if (hours + 1e-9 >= rules.half_day_hours) return ['Half day', '#b45309'];
  return ['Absent', '#b91c1c'];
}

// What a correction request asks for, in plain words: a small badge for the kind of request, then each time as
// "recorded now -> asked" (the changing one in bold), and what the day becomes in hours (Full day / Half day / Absent).
//   r      the request: request_type, in_time, out_time (asked), cur_in, cur_out (recorded now)
export default function CorrectionChange({ r, rules }) {
  const late = r.mode ? r.mode === 'single' : r.request_type === 'Late coming';
  const row = (label, from, to) => {
    const a = hm(from), b = hm(to), same = a && a === b;
    return (
      <div className="cc-row">
        <span className="cc-l">{label}</span>
        <span className="cc-from">{a || '--:--'}</span>
        <span className="cc-arrow">&rarr;</span>
        <span className={same ? 'cc-same' : 'cc-to'}>{b || '--:--'}</span>
        {same && <span className="cc-note">no change</span>}
      </div>
    );
  };
  let result = null;
  if (!late) {
    const a = mins(r.in_time), b = mins(r.out_time);
    if (a !== null && b !== null && b > a) {
      const h = (b - a) / 60; const k = dayKind(h, rules);
      result = <div className="cc-res">{Math.floor(h)}h {Math.round((h % 1) * 60)}m{k && <> &middot; <b style={{ color: k[1] }}>{k[0]}</b></>}</div>;
    }
  }
  return (
    <div className="cc">
      <style>{`
        .cc { line-height:1.3; min-width:170px; }
        .cc-kind { display:inline-block; font-size:.66rem; font-weight:700; letter-spacing:.3px; text-transform:uppercase; padding:1px 8px; border-radius:20px; margin-bottom:4px; background:rgba(100,116,139,.14); color:#475569; }
        .cc-kind.late { background:rgba(245,158,11,.16); color:#b45309; } .cc-kind.miss { background:rgba(59,130,246,.14); color:#1d4ed8; }
        .cc-row { display:flex; align-items:baseline; gap:6px; white-space:nowrap; font-size:.8rem; }
        .cc-l { min-width:42px; opacity:.6; font-size:.7rem; } .cc-from { opacity:.6; } .cc-arrow { opacity:.45; }
        .cc-to { font-weight:800; } .cc-same { font-weight:500; } .cc-note { opacity:.5; font-size:.66rem; }
        .cc-res { font-size:.72rem; margin-top:2px; opacity:.9; }
        html[data-theme="dark"] .cc-kind { background:rgba(148,163,184,.18); color:#cbd5e1; }
        html[data-theme="dark"] .cc-kind.late { background:rgba(245,158,11,.2); color:#fcd34d; } html[data-theme="dark"] .cc-kind.miss { background:rgba(59,130,246,.2); color:#93c5fd; }
      `}</style>
      <span className={'cc-kind ' + (late ? 'late' : 'miss')}>{r.request_type || (late ? 'Late coming' : 'Missed punch')}</span>
      {late ? (r.request_type && r.request_type !== 'Late coming' ? <div className="cc-row"><span className="cc-l">{r.time_label || 'Time'}</span><span className="cc-to">{hm(r.in_time) || '--:--'}</span></div> : row(r.time_label || 'Arrived', r.cur_in, r.in_time)) : <>{row('In', r.cur_in, r.in_time)}{row('Out', r.cur_out, r.out_time)}</>}
      {result}
    </div>
  );
}

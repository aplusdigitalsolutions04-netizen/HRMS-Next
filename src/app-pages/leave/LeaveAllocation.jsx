import React, { useState, useEffect, useCallback } from 'react';
import Swal from 'sweetalert2';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const pjson = (extra = {}) => ({ ...auth(), 'Content-Type': 'application/json', ...extra });

const card = { background: '#fff', border: '1px solid var(--brand-soft-2)', borderRadius: 12, padding: '16px 18px', marginBottom: 14 };
const h3 = { margin: '0 0 3px', fontSize: '1rem', fontWeight: 700, color: '#0f172a' };
const sub = { margin: '0 0 12px', fontSize: '.82rem', color: '#64748b', lineHeight: 1.5 };
const inp = { height: 36, padding: '0 10px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: '.88rem', background: '#fff', color: '#0f172a', outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box', width: '100%' };
const lab = { display: 'block', fontSize: '.74rem', fontWeight: 700, color: '#475569', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '.3px' };
const hint = { fontSize: '.72rem', color: '#94a3b8', marginTop: 3 };

// outside the page component, so typing in a box does not remake it and lose the cursor
const Field = ({ l, h, children }) => <div><label style={lab}>{l}</label>{children}{h && <div style={hint}>{h}</div>}</div>;

function Switch({ on, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      style={{ width: 42, height: 24, borderRadius: 14, border: 'none', cursor: 'pointer', position: 'relative', background: on ? 'var(--brand)' : '#cbd5e1', transition: 'background .15s', flexShrink: 0 }}>
      <span style={{ position: 'absolute', top: 3, left: on ? 21 : 3, width: 18, height: 18, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
    </button>
  );
}

// Which leave a leave day is given, and when: the paid leave first (Casual Leave unless changed), then the unpaid leave for what is beyond it; which day
// takes the paid leave; the Casual Leave rules; a plain-words summary of what happens; and a button that puts the leave saved so far in that order.
export default function LeaveAllocation() {
  const [d, setD] = useState(null);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [q, setQ] = useState({ emp_code: '', monthly: '', yearly: '' });

  const load = useCallback(() => {
    fetch(`${API}/settings/leave-allocation`, { headers: auth() }).then(r => r.json()).then(j => {
      if (!j.rules) { setErr(j.detail || 'Could not load the settings.'); return; }
      setD(j); setErr('');
      setForm({ order: j.order, codes: { ...j.codes }, rules: { ...j.rules } });
    }).catch(() => setErr('Could not load the settings.'));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (err) return <div style={{ padding: 20, color: '#b91c1c' }}>{err}</div>;
  if (!d || !form) return <div style={{ padding: 20, color: '#94a3b8' }}>Loading...</div>;

  const label = (code) => (d.statuses.find(s => s.code === code) || {}).label || code;
  const color = (code) => (d.statuses.find(s => s.code === code) || {}).color || '#64748b';
  const setRule = (k, v) => setForm(f => ({ ...f, rules: { ...f.rules, [k]: v } }));
  const setCode = (k, v) => setForm(f => ({ ...f, codes: { ...f.codes, [k]: v } }));
  const r = form.rules, c = form.codes;
  const canEdit = d.can_edit;
  const n = (v) => (Number.isInteger(Number(v)) ? String(Number(v)) : Number(v).toFixed(1));

  // the plain-words summary of the rules as they are filled in now
  const paid = label(c.paid), unpaid = label(c.unpaid), half = label(c.paidHalf);
  const m = Number(r.monthly) || 0;
  const sample = 3, usedPaid = Math.min(sample, Math.floor(m)), usedUnpaid = sample - usedPaid;
  const lines = [
    m > 0 ? `Every month an employee earns ${n(m)} ${paid} day${m === 1 ? '' : 's'}${Number(r.yearly) > 0 ? `, and at most ${n(r.yearly)} in a year` : ''}.` : `No ${paid} is earned, so every leave day is ${unpaid}.`,
    r.carry ? `Unused ${paid} of the earlier months of the year can be used later.` : `The ${paid} of a month is only for that month.`,
    r.countFrom ? `Leave is counted from ${new Date(r.countFrom + 'T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}: the ${paid} carried forward and the Earned Leave of the months before it are not counted.` : null,
    Number(r.afterMonths) > 0 ? `${paid} can be used only after ${n(r.afterMonths)} month${Number(r.afterMonths) === 1 ? '' : 's'} from the joining date; before that every leave day is ${unpaid}.` : `${paid} can be used from the first day of work.`,
    `A leave day that has no ${paid} left becomes ${unpaid} (the whole day's salary is cut).`,
    Number(r.maxPerLeave) > 0 ? `One leave can use at most ${n(r.maxPerLeave)} ${paid} day${Number(r.maxPerLeave) === 1 ? '' : 's'}; the rest of its days are ${unpaid}.` : `One leave can use as much ${paid} as the employee has.`,
    form.order === 'date' ? `The ${paid} goes to the earliest leave days of the year, whenever the leave was approved. When a leave is approved or cancelled, the year's leave is put in date order again.` : `The ${paid} goes to the leave that was approved first.`,
    r.halfRule === 'cl' ? `A half-day leave uses half a day of ${paid} (${half}) when there is any; otherwise it is an unpaid Half Day.` : `A half-day leave is always an unpaid Half Day.`,
    r.sandwichUsesCl ? `Week offs and holidays that count as leave (sandwich leave) can use ${paid} too.` : `Week offs and holidays that count as leave (sandwich leave) are always ${unpaid}.`,
    m > 0 ? `Example: a ${sample}-day leave in one month is ${usedPaid} ${paid}${usedUnpaid ? ` + ${usedUnpaid} ${unpaid}` : ''}.` : null,
  ].filter(Boolean);

  const saveQuota = async (body) => {
    try {
      const res = await fetch(`${API}/settings/leave-allocation`, { method: 'POST', headers: pjson(), body: JSON.stringify({ action: 'quota', ...body }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.detail || 'Could not save');
      Swal.fire({ icon: 'success', title: j.message, timer: 1400, showConfirmButton: false });
      setQ({ emp_code: '', monthly: '', yearly: '' });
      // only the list is read again, so changes typed above and not yet saved stay
      const fresh = await fetch(`${API}/settings/leave-allocation`, { headers: auth() }).then(x => x.json());
      if (fresh.rules) setD(fresh);
    } catch (e) { Swal.fire({ icon: 'error', title: 'Not saved', text: e.message }); }
  };
  const pickQuota = (code) => { const x = (d.quotas || []).find(o => o.emp_code === code); setQ({ emp_code: code, monthly: x?.monthly ?? '', yearly: x?.yearly ?? '' }); };

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API}/settings/leave-allocation`, { method: 'PUT', headers: pjson(), body: JSON.stringify(form) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.detail || 'Could not save');
      Swal.fire({ icon: 'success', title: 'Saved', text: 'It applies to the leave approved from now on. Press "Apply to the leave already saved" to put the old leave in the same order.', timer: 3200, showConfirmButton: false });
      load();
    } catch (e) { Swal.fire({ icon: 'error', title: 'Not saved', text: e.message }); }
    finally { setSaving(false); }
  };

  const apply = async () => {
    const x = await Swal.fire({
      icon: 'question', title: 'Apply to the leave already saved?',
      html: 'Every approved leave, of every employee, is put back in the order above (' + (form.order === 'date' ? 'the earliest day gets the paid leave' : 'the leave approved first gets it') + '). Attendance of those days changes at once. <b>Payslips that are already made are not changed</b>; make them again if a month needs it.<br/><br/>Save the settings first if you changed them.',
      showCancelButton: true, confirmButtonText: 'Apply now', confirmButtonColor: 'var(--brand)',
    });
    if (!x.isConfirmed) return;
    setBusy(true);
    Swal.fire({ title: 'Working...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
      const res = await fetch(`${API}/settings/leave-allocation`, { method: 'POST', headers: pjson(), body: JSON.stringify({ action: 'rebalance' }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.detail || 'Failed');
      Swal.fire({ icon: 'success', title: 'Done', text: j.message });
    } catch (e) { Swal.fire({ icon: 'error', title: 'Failed', text: e.message }); }
    finally { setBusy(false); }
  };

  const paidOpts = d.statuses;
  const Sel = ({ value, onChange }) => (
    <select style={inp} value={value} disabled={!canEdit} onChange={e => onChange(e.target.value)}>
      {!paidOpts.some(s => s.code === value) && <option value={value}>{value}</option>}
      {paidOpts.map(s => <option key={s.code} value={s.code}>{s.code} - {s.label}</option>)}
    </select>
  );
  const num = (k, max, step = 1) => <input type="number" min="0" max={max} step={step} style={inp} disabled={!canEdit} value={r[k]} onChange={e => setRule(k, e.target.value)} />;
  const Row = ({ l, h, on, set }) => (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, padding: '9px 0', borderBottom: '1px solid #f4f6fa' }}>
      <div><div style={{ fontWeight: 600, fontSize: '.88rem', color: '#0f172a' }}>{l}</div><div style={{ fontSize: '.76rem', color: '#94a3b8' }}>{h}</div></div>
      {canEdit ? <Switch on={on} onChange={set} label={l} /> : <span style={{ fontWeight: 700, color: on ? '#15803d' : '#94a3b8' }}>{on ? 'On' : 'Off'}</span>}
    </div>
  );

  return (
    <div>
      <style>{`
        .la-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:14px; }
        .la-step { display:flex; gap:14px; align-items:flex-start; padding:12px 0; border-bottom:1px solid #f4f6fa; } .la-step:last-child { border-bottom:none; }
        .la-no { width:30px; height:30px; border-radius:50%; background:var(--brand-soft-2, #f3e8dd); color:var(--brand-dark, var(--brand)); font-weight:700; display:flex; align-items:center; justify-content:center; flex-shrink:0; }
        .la-opt { display:flex; gap:10px; align-items:flex-start; padding:10px 12px; border:1px solid #e2e8f0; border-radius:10px; cursor:pointer; margin-bottom:8px; }
        .la-opt.on { border-color:var(--brand); background:var(--brand-soft, var(--brand-tint)); }
        .la-sum li { margin:6px 0; font-size:.86rem; color:#334155; line-height:1.5; }
        html[data-theme="dark"] .la-card { background:var(--d-surface) !important; border-color:var(--d-line) !important; }
        html[data-theme="dark"] .la-card h3, html[data-theme="dark"] .la-sum li { color:var(--d-ink) !important; }
        html[data-theme="dark"] .la-card select, html[data-theme="dark"] .la-card input[type=number] { background:var(--d-surface-2) !important; border-color:var(--d-line) !important; color:var(--d-ink) !important; }
        html[data-theme="dark"] .la-opt { border-color:var(--d-line); } html[data-theme="dark"] .la-opt.on { background:var(--d-surface-2); }
      `}</style>
      <div className="ph">
        <div>
          <h1>Leave Allocation</h1>
          <p>Which leave a leave day gets, and when. The paid leave comes first; what is beyond it becomes unpaid leave.</p>
        </div>
        {canEdit && <button type="button" className="btn-p" onClick={save} disabled={saving} style={{ height: 38, padding: '0 20px' }}>{saving ? 'Saving...' : 'Save'}</button>}
      </div>

      <div className="la-card" style={card}>
        <h3 style={h3}>Which leave comes first</h3>
        <p style={sub}>The status is the one saved in attendance for that day. They come from the Status Master (Settings), so a status can be renamed or recoloured there.</p>
        <div className="la-step">
          <div className="la-no">1</div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: 2 }}><span style={{ color: color(c.paid) }}>{label(c.paid)}</span> <span style={{ fontWeight: 500, color: '#94a3b8', fontSize: '.8rem' }}>paid &middot; used first</span></div>
            <div className="la-grid" style={{ marginTop: 8 }}>
              <Field l="Status of a full day"><Sel value={c.paid} onChange={v => setCode('paid', v)} /></Field>
              <Field l="Status of a half day"><Sel value={c.paidHalf} onChange={v => setCode('paidHalf', v)} /></Field>
            </div>
          </div>
        </div>
        <div className="la-step">
          <div className="la-no">2</div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: 2 }}><span style={{ color: color(c.unpaid) }}>{label(c.unpaid)}</span> <span style={{ fontWeight: 500, color: '#94a3b8', fontSize: '.8rem' }}>unpaid &middot; when the paid leave is not there</span></div>
            <div className="la-grid" style={{ marginTop: 8 }}>
              <Field l="Status" h="The salary of the day is cut for it (set in the Status Master)."><Sel value={c.unpaid} onChange={v => setCode('unpaid', v)} /></Field>
            </div>
          </div>
        </div>
      </div>

      <div className="la-card" style={card}>
        <h3 style={h3}>Which day gets the paid leave</h3>
        <p style={sub}>When an employee has two leaves in a month but only one paid day, which one gets it?</p>
        {[
          ['date', 'The earliest leave day (recommended)', 'The leave with the earlier date gets the paid leave, even if it was approved later. When a leave is approved or cancelled, the year is put in date order again.'],
          ['approval', 'The leave approved first', 'Whoever is approved first takes the paid leave; a leave approved later gets unpaid leave even if its dates are earlier.'],
        ].map(([k, t, ds]) => (
          <label key={k} className={`la-opt${form.order === k ? ' on' : ''}`} style={{ cursor: canEdit ? 'pointer' : 'default' }}>
            <input type="radio" name="la-order" checked={form.order === k} disabled={!canEdit} onChange={() => setForm(f => ({ ...f, order: k }))} style={{ marginTop: 3 }} />
            <span><b style={{ fontSize: '.9rem' }}>{t}</b><span style={{ display: 'block', fontSize: '.78rem', color: '#64748b', marginTop: 2 }}>{ds}</span></span>
          </label>
        ))}
      </div>

      <div className="la-card" style={card}>
        <h3 style={h3}>How much paid leave there is</h3>
        <p style={sub}>The rules of the paid leave (Casual Leave).</p>
        <div className="la-grid">
          <Field l="Days earned in a month" h="Every calendar month.">{num('monthly', 31, 0.5)}</Field>
          <Field l="Most days in a year" h="January to December. 0 means no yearly limit.">{num('yearly', 366, 0.5)}</Field>
          <Field l="Can be used after (months from joining)" h="0 means from the first day.">{num('afterMonths', 60)}</Field>
          <Field l="Most days one leave can use" h="The rest of the leave becomes unpaid. 0 means no limit.">{num('maxPerLeave', 366, 0.5)}</Field>
          <Field l="Count leave from (date)" h="For a portal started in the middle of a year: Casual Leave carried forward and Earned Leave are counted from this month, not from January. Empty means from January.">
            <input type="date" style={inp} disabled={!canEdit} value={r.countFrom || ''} onChange={e => setRule('countFrom', e.target.value)} />
          </Field>
        </div>
        <div style={{ marginTop: 10 }}>
          <Row l="Carry unused days to later months" h="On: with 1 a month and none used, March has 3. Off: a month's days are only for that month." on={!!r.carry} set={v => setRule('carry', v)} />
          <Row l="A half-day leave uses half a day of paid leave" h="On: half paid leave when there is one, otherwise an unpaid Half Day. Off: always an unpaid Half Day." on={r.halfRule === 'cl'} set={v => setRule('halfRule', v ? 'cl' : 'unpaid')} />
          <Row l="Sandwich days can use the paid leave" h="Off: week offs and holidays counted as leave (Attendance Settings > sandwich leave) are always unpaid." on={!!r.sandwichUsesCl} set={v => setRule('sandwichUsesCl', v)} />
        </div>
      </div>

      <div className="la-card" style={card}>
        <h3 style={h3}>A different quota for an employee</h3>
        <p style={sub}>Only for the people who get more or less than the company rule above. A box left empty follows the company rule. To give more days in a year, raise the days a month too.</p>
        {canEdit && (
          <div className="la-grid" style={{ alignItems: 'end' }}>
            <Field l="Employee">
              <select style={inp} value={q.emp_code} onChange={e => pickQuota(e.target.value)}>
                <option value="">Select an employee</option>
                {(d.employees || []).map(e => <option key={e.emp_code} value={e.emp_code}>{e.full_name} ({e.emp_code})</option>)}
              </select>
            </Field>
            <Field l="Days earned in a month"><input type="number" min="0" max="31" step="0.5" style={inp} value={q.monthly} placeholder={`Company: ${d.rules.monthly}`} onChange={e => setQ({ ...q, monthly: e.target.value })} /></Field>
            <Field l="Most days in a year"><input type="number" min="0" max="366" step="0.5" style={inp} value={q.yearly} placeholder={`Company: ${d.rules.yearly}`} onChange={e => setQ({ ...q, yearly: e.target.value })} /></Field>
            <button type="button" className="btn-p" disabled={!q.emp_code} onClick={() => saveQuota(q)} style={{ height: 36, padding: '0 18px' }}>Save quota</button>
          </div>
        )}
        {(d.quotas || []).length === 0 ? <div style={{ ...hint, marginTop: 10 }}>Everyone follows the company rule.</div> : (d.quotas || []).map(x => (
          <div key={x.emp_code} style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', padding: '9px 0', borderBottom: '1px solid #f4f6fa', fontSize: '.86rem' }}>
            <b style={{ flex: 1, minWidth: 160 }}>{x.full_name} ({x.emp_code})</b>
            <span>{x.monthly ?? d.rules.monthly} a month</span>
            <span>{x.yearly ?? d.rules.yearly} a year</span>
            {canEdit && <button type="button" className="btn-o" onClick={() => saveQuota({ emp_code: x.emp_code, monthly: '', yearly: '' })} style={{ height: 30, padding: '0 12px' }}>Remove</button>}
          </div>
        ))}
      </div>

      <div className="la-card" style={card}>
        <h3 style={h3}>What happens, in words</h3>
        <p style={sub}>This is made from the values above, as they are filled in now.</p>
        <ul className="la-sum" style={{ margin: 0, paddingLeft: 20 }}>{lines.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </div>

      {canEdit && (
        <div className="la-card" style={card}>
          <h3 style={h3}>Apply to the leave already saved</h3>
          <p style={sub}>Saving changes the leave approved from now on. This button puts every approved leave that is already in attendance in the same order, for all employees. The days of that leave in attendance change at once; payslips that are already made stay as they are.</p>
          <button type="button" className="btn-o" onClick={apply} disabled={busy} style={{ height: 38, padding: '0 18px' }}>{busy ? 'Working...' : 'Apply to the leave already saved'}</button>
        </div>
      )}
    </div>
  );
}

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Swal from 'sweetalert2';
import CorrectionChange, { fmtWhen } from '../../attendance/CorrectionChange';

const API = '/api';
import useLiveRefresh from '@/lib/live';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const fmt = (d) => { try { return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return d; } };
const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const EMPTY = { request_type: 'Missed punch', attendance_date: '', in_time: '', out_time: '', reason: '' };

// Two kinds of request, both with a reason: "Missed punch" (the times you were in) and "Late coming" (the time you
// arrived). The reporting manager approves first, then HR. Approved missed punches correct that day's attendance.
// Managers also see their team's requests here.
export default function CorrectionsPanel({ prefillDate, prefillNonce, dayTimes = {} }) {
  const [list, setList] = useState([]);
  const [team, setTeam] = useState([]);
  const [form, setForm] = useState({ ...EMPTY, attendance_date: prefillDate || '' });
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState(null);
  const [busy, setBusy] = useState('');
  // the kinds of correction come from Masters > Correction Types (Missed punch and Late coming unless HR changed the list)
  const [types, setTypes] = useState([{ name: 'Missed punch', mode: 'both', time_label: '' }, { name: 'Late coming', mode: 'single', time_label: 'Arrived at' }]);
  useEffect(() => { fetch(`${API}/correction-types`, { headers: auth() }).then(r => r.json()).then(d => { if (Array.isArray(d.types) && d.types.length) setTypes(d.types); }).catch(() => {}); }, []);
  const tcur = types.find(t => t.name === form.request_type) || { name: form.request_type, mode: form.request_type === 'Late coming' ? 'single' : 'both', time_label: form.request_type === 'Late coming' ? 'Arrived at' : '' };
  const late = tcur.mode === 'single';
  const tlabel = tcur.time_label || 'Time';
  // can this month still be corrected (HR's cut-off), and the Full / Half day hours
  const [win, setWin] = useState(null);
  const monthOfForm = String(form.attendance_date || '').slice(0, 7);
  useEffect(() => {
    fetch(`${API}/my-attendance/correction-window${/^\d{4}-\d{2}$/.test(monthOfForm) ? `?month=${monthOfForm}` : ''}`, { headers: auth() }).then(r => r.json()).then(d => setWin(d.full_day_hours ? d : null)).catch(() => {});
  }, [monthOfForm]);
  const closed = !!(win && win.month === monthOfForm && win.open === false);
  const closeText = (w) => fmtWhen(w.closes_at);

  const load = useCallback(() => {
    fetch(`${API}/attendance/regularization`, { headers: auth() }).then(r => r.json()).then(d => setList(d.requests || [])).catch(() => {});
    fetch(`${API}/attendance/regularization?team=1`, { headers: auth() }).then(r => r.json()).then(d => setTeam(d.requests || [])).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load);
  // the times already recorded for a day are put in the form, so only what is missing has to be added (a day with the check-in only: add the out time)
  const hm = (t) => (t && String(t) !== '--:--' ? String(t).slice(0, 5) : '');
  const recorded = (date) => { const x = dayTimes[date]; return x ? { in_time: hm(x.in_time), out_time: hm(x.out_time) } : null; };
  const withRecorded = (f, date) => { const r = recorded(date); return r ? { ...f, attendance_date: date, in_time: r.in_time, out_time: r.out_time } : { ...f, attendance_date: date }; };
  useEffect(() => { if (prefillDate) setForm(f => withRecorded(f, prefillDate)); }, [prefillDate, prefillNonce]);
  // the day's records can arrive after the form was opened (coming from the dashboard): fill the times once they are there, once for each day
  const filledFor = useRef('');
  useEffect(() => { filledFor.current = ''; }, [prefillDate, prefillNonce]);
  useEffect(() => {
    if (editId || !form.attendance_date || filledFor.current === form.attendance_date) return;
    const r = recorded(form.attendance_date);
    if (!r) return;
    filledFor.current = form.attendance_date;
    if ((r.in_time || r.out_time) && !form.in_time && !form.out_time) setForm(f => ({ ...f, in_time: r.in_time, out_time: r.out_time }));
  });

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(editId ? `${API}/attendance/regularization/${editId}` : `${API}/attendance/regularization`, { method: editId ? 'PUT' : 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Could not send the request');
      Swal.fire({ icon: 'success', title: editId ? 'Request updated' : 'Request sent', text: editId ? 'Your changes were sent to the person who is reviewing it.' : d.message + ' (for ' + fmt(form.attendance_date) + ') You will get a notification.', timer: 2400, showConfirmButton: false });
      setEditId(null);
      setForm({ ...EMPTY, request_type: form.request_type });
      load();
    } catch (err) { Swal.fire({ icon: 'error', title: 'Error', text: err.message }); }
    finally { setSaving(false); }
  };

  const startEdit = (r) => {
    setEditId(r.id);
    setForm({ request_type: r.request_type, attendance_date: r.attendance_date, in_time: r.in_time || '', out_time: r.out_time || '', reason: r.reason || '' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const stopEdit = () => { setEditId(null); setForm({ ...EMPTY, request_type: form.request_type }); };

  const decide = async (r, action) => {
    let note = '';
    if (action === 'reject') {
      const x = await Swal.fire({ title: 'Reject this request?', input: 'text', inputPlaceholder: 'Reason (the employee will see it)', showCancelButton: true, confirmButtonText: 'Reject', confirmButtonColor: '#dc2626', inputValidator: v => (!v || !v.trim() ? 'Please write a reason' : null) });
      if (!x.isConfirmed) return;
      note = x.value.trim();
    } else {
      const x = await Swal.fire({ icon: 'question', title: 'Approve and send to HR?', showCancelButton: true, confirmButtonText: 'Approve', confirmButtonColor: 'var(--brand)' });
      if (!x.isConfirmed) return;
    }
    setBusy(r.id);
    try {
      const res = await fetch(`${API}/attendance/regularization/${r.id}`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action, note }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || 'Failed');
      Swal.fire({ icon: 'success', title: d.message, timer: 1500, showConfirmButton: false });
      load();
    } catch (err) { Swal.fire({ icon: 'error', title: 'Error', text: err.message }); }
    finally { setBusy(''); }
  };

  const pill = (r) => {
    const s = r.status;
    const m = { Pending: ['#fffbeb', '#b45309'], Approved: ['#f0fdf4', '#15803d'], Rejected: ['#fef2f2', '#b91c1c'] }[s] || ['#f1f5f9', '#475569'];
    const text = s === 'Pending' ? (r.awaiting === 'MANAGER' ? 'With manager' : r.awaiting === 'HR' ? 'With HR' : 'Pending') : s;
    return <span style={{ background: m[0], color: m[1], padding: '2px 9px', borderRadius: 20, fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap' }}>{text}</span>;
  };
    const inp = { height: 36, padding: '0 11px', border: '1px solid #e2e8f0', borderRadius: 9, fontSize: 13, outline: 'none', width: '100%', boxSizing: 'border-box', fontFamily: 'inherit' };
  const lab = { display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 6 };
  const th = { textAlign: 'left', padding: '8px 12px', fontSize: 11, textTransform: 'uppercase', letterSpacing: '.4px', color: '#64748b', background: '#f8fafc', borderBottom: '1px solid var(--brand-soft-2)' };
  const td = { padding: '8px 12px', fontSize: 13, borderBottom: '1px solid #f4f6fa' };

  return (
    <div>
      {team.length > 0 && (
        <div style={{ background: '#fff', border: '1px solid #fde68a', borderRadius: 12, overflow: 'hidden', marginBottom: 14 }}>
          <div style={{ padding: '12px 14px', fontWeight: 700, fontSize: '.9rem', background: '#fffbeb', color: '#92400e' }}>Waiting for your approval ({team.length})</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Employee', 'Date', 'What to correct', 'Reason', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {team.map(r => (
                  <tr key={r.id}>
                    <td style={{ ...td, fontWeight: 600 }}>{r.employee_name}<div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 500 }}>{r.emp_code}</div></td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{fmt(r.attendance_date)}</td>
                    <td style={td}><CorrectionChange r={r} rules={win} /></td>
                    <td style={{ ...td, maxWidth: 260 }}>{r.reason}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <button className="btn-p" style={{ height: 30, padding: '0 12px', marginRight: 6 }} disabled={busy === r.id} onClick={() => decide(r, 'approve')}>Approve</button>
                      <button className="btn-o" style={{ height: 30, padding: '0 12px', color: '#b91c1c' }} disabled={busy === r.id} onClick={() => decide(r, 'reject')}>Reject</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 20, alignItems: 'start' }} className="corr-grid">
        <form onSubmit={submit} style={{ background: '#fff', border: '1px solid var(--brand-soft-2)', borderRadius: 12, padding: 22, width: '100%', boxSizing: 'border-box' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, marginBottom: 20 }}>
            {types.map(({ name: k }) => { const l = k; return (
              <button key={k} type="button" onClick={() => !editId && setForm(f => ({ ...f, request_type: k }))} disabled={!!editId && form.request_type !== k} aria-pressed={form.request_type === k}
                style={{ padding: '7px 10px', minHeight: 34, lineHeight: 1.2, borderRadius: 20, border: '1px solid ' + (form.request_type === k ? 'var(--brand)' : '#e2e8f0'), background: form.request_type === k ? 'var(--brand)' : '#fff', color: form.request_type === k ? '#fff' : '#475569', fontWeight: 600, fontSize: 12.5, cursor: 'pointer' }}>{l}</button>
            ); })}
          </div>
          {editId && <div style={{ background: 'var(--brand-soft)', color: 'var(--brand-dark)', borderRadius: 8, padding: '6px 10px', fontSize: 12.5, fontWeight: 600, marginBottom: 10 }}>Editing your request <button type="button" onClick={stopEdit} style={{ float: 'right', border: 'none', background: 'none', color: 'var(--brand-dark)', cursor: 'pointer', fontWeight: 700 }}>Cancel</button></div>}
          <h3 style={{ margin: '0 0 6px', fontSize: '1rem' }}>{late ? tcur.name : 'Missed a punch?'}</h3>
          <p style={{ margin: '0 0 18px', fontSize: 12.5, lineHeight: 1.55, color: '#64748b' }}>
            {late ? `Tell the day, the time (${tlabel.toLowerCase()}) and why. Your reporting manager approves first, then HR.` : 'Tell the day and the times you were in. Your reporting manager approves first, then HR. Once approved, that day\'s attendance is corrected.'}
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginBottom: 12 }}>
          <div><label style={lab}>Date</label><input type="date" style={inp} max={todayStr()} required value={form.attendance_date} onChange={e => { const v = e.target.value; setForm(f => (editId ? { ...f, attendance_date: v } : withRecorded({ ...f, in_time: '', out_time: '' }, v))); }} /></div>
                      <div><label style={lab}>{late ? tlabel : 'In time'}</label><input type="time" style={inp} required value={form.in_time} onChange={e => setForm(f => ({ ...f, in_time: e.target.value }))} /></div>
            {!late && <div><label style={lab}>Out time</label><input type="time" style={inp} required value={form.out_time} onChange={e => setForm(f => ({ ...f, out_time: e.target.value }))} /></div>}
                    </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 24px', marginBottom: 16 }}>
            {(() => { const r = recorded(form.attendance_date); return r ? <div style={{ fontSize: 12, color: '#64748b', margin: 0 }}>Recorded for this day: In <b>{r.in_time || 'missing'}</b> &middot; Out <b style={!r.out_time ? { color: '#b91c1c' } : undefined}>{r.out_time || 'missing'}</b></div> : null; })()}
          {win && win.month === monthOfForm && (closed
            ? <div style={{ background: '#fef2f2', color: '#b91c1c', borderRadius: 8, padding: '8px 10px', fontSize: 12.5, fontWeight: 600, marginBottom: 0 }}>Corrections for this month closed on {closeText(win)}. Please ask HR to re-open it.</div>
            : <div style={{ fontSize: 12, color: '#64748b', marginBottom: 0, lineHeight: 1.5 }}>{win.unlocked ? 'HR re-opened this month' : 'Corrections for this month close'} on <b>{win.unlocked ? fmtWhen(win.until) : closeText(win)}</b>.</div>)}
          </div>
          <div style={{ marginBottom: 18 }}><label style={lab}>Reason</label><textarea rows={3} style={{ ...inp, height: 'auto', padding: '8px 11px', resize: 'vertical' }} required placeholder={late ? (tcur.name === 'Late coming' ? 'e.g. Heavy traffic, bus was late' : 'Say what happened') : 'e.g. Biometric was not working, forgot to punch out'} value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} /></div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button type="submit" className="btn-p" disabled={saving || closed} style={{ minWidth: 180 }}>{saving ? 'Sending...' : editId ? 'Save changes' : 'Send request'}</button></div>
        </form>

        <div style={{ background: '#fff', border: '1px solid var(--brand-soft-2)', borderRadius: 12, overflow: 'hidden' }}>
          <div style={{ padding: '12px 14px', fontWeight: 700, fontSize: '.9rem', borderBottom: '1px solid #eef2f7' }}>My requests</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Date', 'What to correct', 'Reason', 'Status', ''].map((h, i) => <th key={i} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {list.length === 0 ? (
                  <tr><td colSpan="5" style={{ textAlign: 'center', padding: 26, color: '#94a3b8', fontSize: 13 }}>No requests yet.</td></tr>
                ) : list.map(r => (
                  <tr key={r.id}>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>{fmt(r.attendance_date)}</td>
                    <td style={td}><CorrectionChange r={r} rules={win} /></td>
                    <td style={{ ...td, maxWidth: 240 }}>{r.reason}{r.review_note && <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Note: {r.review_note}</div>}</td>
                    <td style={td}>{pill(r)}</td>
                    <td style={td}>{Number(r.can_edit) === 1 && <button type="button" className="btn-o" style={{ height: 28, padding: '0 10px', fontSize: 12 }} onClick={() => startEdit(r)}>Edit</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

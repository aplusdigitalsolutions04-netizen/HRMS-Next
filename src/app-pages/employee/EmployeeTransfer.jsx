import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Swal from 'sweetalert2';

// Employee > Transfer to another company: one page. The employee leaves this company (an exit is recorded and the history stays here)
// and joins the other company with a new Employee ID. HR chooses what goes along.
const API = '/api';
const INCLUDE = [
  ['education', 'Education and previous company', 'College, course, specialization, CGPA, previous company.'],
  ['bank', 'Bank, PAN and UAN', 'Bank name, account number, PAN, UAN and the pay mode.'],
  ['documents', 'Uploaded documents', 'Identity proof (PAN Card), address proof (Aadhaar Card), resume, marksheets, letters and the other files.'],
  ['photo', 'Photograph', 'The photograph and the profile picture.'],
  ['official', 'Official email and number', 'The company email, the Google mail and the official phone number.'],
  ['login', 'Same login password', 'If not ticked, a new temporary password is made and shown once after the transfer.'],
];
const CSS = `
.et { max-width: 980px; }
.et h1 { margin: 0 0 2px; font-size: 1.5rem; }
.et .et-sub { color: var(--text-muted, #64748b); font-size: .9rem; margin: 0 0 16px; }
.et-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
.et-card { background: var(--bg-secondary, #fff); border: 1px solid var(--border, var(--brand-soft-2)); border-radius: 14px; padding: 18px 20px; }
.et-card h3 { margin: 0 0 4px; font-size: 1rem; }
.et-card .et-hint { margin: 0 0 12px; font-size: .8rem; color: var(--text-muted, #64748b); }
.et label.et-l { display: block; margin: 12px 0 4px; font-size: .72rem; font-weight: 700; text-transform: uppercase; letter-spacing: .4px; color: var(--text-muted, #64748b); }
.et-in { width: 100%; box-sizing: border-box; height: 40px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--border, var(--brand-line)); background: var(--bg-primary, #fff); color: var(--text-main, inherit); font: inherit; }
.et-in:focus { outline: none; border-color: var(--primary, var(--brand)); }
.et-row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.et-opt { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; margin-top: 8px; border: 1px solid var(--border, var(--brand-soft-2)); border-radius: 10px; cursor: pointer; }
.et-opt.on { border-color: var(--primary, var(--brand)); background: var(--primary-light, var(--brand-soft)); }
.et-opt.fixed { opacity: .85; cursor: default; }
.et-opt input { margin-top: 3px; }
.et-opt b { display: block; font-size: .88rem; }
.et-opt span { font-size: .78rem; color: var(--text-muted, #64748b); }
.et-warn { margin: 0 0 14px; padding: 10px 14px; border-radius: 10px; background: #fef3c7; color: #92400e; font-size: .85rem; }
.et-after { margin: 14px 0 0; font-size: .8rem; color: var(--text-muted, #64748b); line-height: 1.5; }
.et-actions { display: flex; gap: 10px; margin-top: 16px; }
@media (max-width: 860px) { .et-grid { grid-template-columns: 1fr; } }
`;

export default function EmployeeTransfer() {
  const { id } = useParams();
  const navigate = useNavigate();
  const H = { Authorization: 'Bearer ' + sessionStorage.getItem('token') };
  const today = new Date().toISOString().slice(0, 10);
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ to_company_id: '', new_emp_code: '', new_employee_code: '', last_working_day: today, joining_date: today, designation: '', el_to_carry: '0', note: '' });
  const [inc, setInc] = useState({});
  const up = (k, v) => setF(x => ({ ...x, [k]: v }));

  useEffect(() => {
    fetch(`${API}/employee/transfer?employee_id=${id}`, { headers: H }).then(async r => {
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || 'Could not open the transfer');
      setInfo(d);
      setF(x => ({ ...x, to_company_id: d.companies[0]?.id || '', new_emp_code: d.suggested_emp_code || '' }));
    }).catch(e => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const submit = async (e) => {
    e.preventDefault();
    if (!f.new_emp_code.trim() || !f.last_working_day || !f.joining_date) { Swal.fire({ icon: 'info', title: 'Fill the form', text: 'The new Employee ID and both dates are needed.' }); return; }
    const co = info.companies.find(c => c.id === f.to_company_id);
    const ok = await Swal.fire({ icon: 'question', title: `Transfer ${info.employee.full_name}?`, text: `The employee leaves this company on ${f.last_working_day} and joins ${co ? co.name : 'the other company'} as ${f.new_emp_code}. This cannot be undone from here.`, showCancelButton: true, confirmButtonText: 'Transfer' });
    if (!ok.isConfirmed) return;
    setBusy(true);
    try {
      const r = await fetch(`${API}/employee/transfer`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ employee_id: id, ...f, el_to_carry: f.el_to_carry || 0, include: Object.keys(inc).filter(k => inc[k]) }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || 'Could not transfer');
      await Swal.fire({ icon: 'success', title: 'Transferred', text: d.message + (d.temp_password ? ` Temporary password for the new login: ${d.temp_password}. The employee must change it at the first sign-in. Note it now, it is not shown again.` : '') });
      navigate('/employees/manage');
    } catch (x) { Swal.fire({ icon: 'error', title: 'Not transferred', text: x.message }); }
    finally { setBusy(false); }
  };

  if (err) return (<div className="et"><style>{CSS}</style><h1>Transfer to another company</h1><p className="et-warn">{err}</p><button className="btn-o" onClick={() => navigate(-1)}>&larr; Back</button></div>);
  if (!info) return <div className="et"><style>{CSS}</style><p>Loading...</p></div>;
  const e0 = info.employee;
  return (
    <div className="et">
      <style>{CSS}</style>
      <div className="ph">
        <div><h1>Transfer to another company</h1><p className="et-sub">{e0.full_name} · Employee ID {e0.emp_code}. The employee leaves this company (an exit is recorded, the history stays here) and joins the other company with a new Employee ID.</p></div>
        <div className="ph-actions"><button type="button" className="btn-o" onClick={() => navigate(-1)}>&larr; Back</button></div>
      </div>
      {!info.companies.length && <p className="et-warn">There is no other active company you can use. Add one in Settings &gt; Companies.</p>}
      {info.pending_requests > 0 && <p className="et-warn"><b>{info.pending_requests} leave, WFH or correction request(s) of this employee are still waiting.</b> Decide them first; the transfer is refused until then.</p>}
      <form onSubmit={submit}>
        <div className="et-grid">
          <div className="et-card">
            <h3>Where and when</h3>
            <p className="et-hint">The new company, the new numbers and the dates.</p>
            <label className="et-l">Joins company</label>
            <select className="et-in" value={f.to_company_id} onChange={e => up('to_company_id', e.target.value)}>
              {info.companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <div className="et-row2">
              <div><label className="et-l">New Employee ID</label><input className="et-in" maxLength={50} value={f.new_emp_code} onChange={e => up('new_emp_code', e.target.value)} /></div>
              <div><label className="et-l">New Employee Code</label><input className="et-in" maxLength={50} placeholder="Optional, typed by HR" value={f.new_employee_code} onChange={e => up('new_employee_code', e.target.value)} /></div>
            </div>
            <div className="et-row2">
              <div><label className="et-l">Last working day here</label><input className="et-in" type="date" value={f.last_working_day} onChange={e => up('last_working_day', e.target.value)} /></div>
              <div><label className="et-l">Joining date there</label><input className="et-in" type="date" value={f.joining_date} onChange={e => up('joining_date', e.target.value)} /></div>
            </div>
            <label className="et-l">Designation there</label>
            <input className="et-in" maxLength={100} placeholder={e0.designation ? `Empty keeps: ${e0.designation}` : 'Empty keeps the same'} value={f.designation} onChange={e => up('designation', e.target.value)} />
            <div className="et-row2">
              <div><label className="et-l">Earned Leave to carry over (days)</label><input className="et-in" type="number" min="0" step="0.5" value={f.el_to_carry} onChange={e => up('el_to_carry', e.target.value)} /></div>
              <div><label className="et-l">Note</label><input className="et-in" maxLength={300} placeholder="Optional" value={f.note} onChange={e => up('note', e.target.value)} /></div>
            </div>
          </div>
          <div className="et-card">
            <h3>What goes to the new company</h3>
            <p className="et-hint">Tick what should be copied to the new record.</p>
            <label className="et-opt fixed on"><input type="checkbox" checked disabled /><div><b>Basic details (always)</b><span>Name, email, mobile numbers, addresses, date of birth, father / spouse name and work location.</span></div></label>
            {INCLUDE.map(([k, t, d]) => (
              <label key={k} className={`et-opt${inc[k] ? ' on' : ''}`}><input type="checkbox" checked={!!inc[k]} onChange={e => setInc(x => ({ ...x, [k]: e.target.checked }))} /><div><b>{t}</b><span>{d}</span></div></label>
            ))}
            <p className="et-after">Casual Leave starts afresh in the new company. The reporting manager and the salary structure are set there after the transfer.</p>
          </div>
        </div>
        <div className="et-actions">
          <button type="submit" className="btn-p" disabled={busy || !info.companies.length || info.pending_requests > 0}>{busy ? 'Transferring...' : 'Transfer'}</button>
          <button type="button" className="btn-o" onClick={() => navigate(-1)}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

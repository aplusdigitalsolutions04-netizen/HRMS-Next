import React, { useState, useEffect, useCallback } from 'react';
import Swal from 'sweetalert2';
import { textToHtml, localYmd } from '@/lib/rich-text';

const API = '/api';
const auth = () => ({ Authorization: 'Bearer ' + sessionStorage.getItem('token') });
const JH = () => ({ ...auth(), 'Content-Type': 'application/json' });
const EMPTY = { id: null, title: '', body: '', is_pinned: false, starts_on: '', expires_on: '', send_mail: true, audience_mode: 'all', audience: [], people: [] };

// HR posts a notice here; every employee sees it on the home page until its end date.
export default function Announcements() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [f, setF] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [people, setPeople] = useState(null); // how many employees a mail would reach
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (q.trim().length < 2) { setFound([]); return; }
      fetch(`${API}/directory?search=${encodeURIComponent(q.trim())}&per_page=8`, { headers: auth() }).then(r => r.json()).then(d => setFound(d.people || [])).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => { fetch(`${API}/announcements?recipients=1`, { headers: auth() }).then(r => r.json()).then(d => setPeople(d.recipients)).catch(() => {}); }, []);
  const today = localYmd(new Date()); // today on this computer's calendar (not the UTC date)

  const load = useCallback(() => {
    fetch(`${API}/announcements?all=1`, { headers: auth() }).then(r => r.json()).then(d => setRows(d.announcements || [])).catch(() => setRows([])).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const call = async (url, method, body, ok) => {
    setBusy(true);
    try {
      const res = await fetch(url, { method, headers: JH(), body: body ? JSON.stringify(body) : undefined });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.detail || 'Failed');
      // a new notice reports who was told (the bell of every employee and, when chosen, one mail to all)
      const mailLine = d.mail ? (d.mail.sent ? `Mail sent to ${d.mail.sent} employees.` : `The mail was not sent: ${d.mail.error || 'unknown error'}`) : '';
      const bell = d.notified ? `${d.notified} employees were notified.` : '';
      Swal.fire({ icon: d.mail && !d.mail.sent ? 'warning' : 'success', title: ok, text: [bell, mailLine].filter(Boolean).join(' '), ...(d.mail || d.notified ? {} : { timer: 1200, showConfirmButton: false }) });
      load();
      return true;
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); return false; }
    finally { setBusy(false); }
  };

  const save = async (e) => {
    e.preventDefault();
    const body = { title: f.title, body: f.body, is_pinned: f.is_pinned, starts_on: f.starts_on || null, expires_on: f.expires_on || null, send_mail: !f.id && !!f.send_mail, audience_mode: f.audience_mode, audience: f.audience };
    if (f.audience_mode === 'selected' && f.audience.length === 0) { Swal.fire({ icon: 'warning', title: 'Pick the employees', text: 'Choose the employees this notice is for, or choose all employees.' }); return; }
    // the mail is shown first: who gets it and what it says; it is sent only after this is confirmed
    if (body.send_mail) {
      const esc = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
      const who = f.audience_mode === 'selected' ? `${f.audience.length} selected employee${f.audience.length === 1 ? '' : 's'}` : `all employees${people != null ? ` (${people} with an email address)` : ''}`;
      const info = await fetch(`${API}/announcements?template=1`, { headers: auth() }).then(r => r.json()).catch(() => ({}));
      const tpl = info.template || { subject: 'Announcement: {title}', body: '<p><b>{title}</b></p><p>{message}</p>' };
      const fill = (text, message) => String(text).replace(/\{{1,2}\s*(title|message|company_name)\s*\}{1,2}/gi, (_m, k) => (k.toLowerCase() === 'title' ? esc(f.title) : k.toLowerCase() === 'message' ? message : esc(info.company_name || '')));
      const isHtml = /<\/?(p|div|br|table|h[1-6]|ul|ol)\b/i.test(tpl.body);
      const ok = await Swal.fire({
        title: 'Preview of the mail', width: 620, showCancelButton: true, confirmButtonText: 'Post and send the mail', cancelButtonText: 'Back',
        html: `<div style="text-align:left;font-size:13px;color:#475569;margin-bottom:8px">To: <b>${who}</b> (each employee gets it alone, nobody sees the others)<br>Subject: <b>${fill(tpl.subject, '')}</b></div><div style="text-align:left;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;font-family:Arial,sans-serif;font-size:14px;line-height:1.6;max-height:280px;overflow:auto;background:#fff;color:#1f2937;${isHtml ? '' : 'white-space:pre-wrap'}">${fill(tpl.body, textToHtml(f.body).replace(/\n/g, '<br>'))}</div>`,
      });
      if (!ok.isConfirmed) return;
    }
    const done = f.id
      ? await call(`${API}/announcements/${f.id}`, 'PUT', body, 'Announcement updated')
      : await call(`${API}/announcements`, 'POST', body, 'Announcement posted');
    if (done) setF(EMPTY);
  };
  const edit = (n) => { let ids = []; try { ids = n.audience ? JSON.parse(n.audience) : []; } catch { ids = []; } setF({ id: n.id, title: n.title, body: n.body || '', is_pinned: !!n.is_pinned, starts_on: n.starts_on || '', expires_on: n.expires_on || '', send_mail: false, audience_mode: ids.length ? 'selected' : 'all', audience: ids, people: ids.map(id => ({ id, name: 'Employee', code: '' })) }); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const remove = async (n) => {
    const x = await Swal.fire({ icon: 'warning', title: `Remove "${n.title}"?`, text: 'Employees will no longer see it.', showCancelButton: true, confirmButtonText: 'Remove', confirmButtonColor: '#dc2626' });
    if (x.isConfirmed) { await call(`${API}/announcements/${n.id}`, 'DELETE', null, 'Removed'); if (f.id === n.id) setF(EMPTY); }
  };
  const state = (n) => (n.starts_on && n.starts_on > today ? ['Scheduled', '#1d4ed8', '#dbeafe'] : n.expires_on && n.expires_on < today ? ['Ended', '#64748b', '#f1f5f9'] : ['Live', '#15803d', '#dcfce7']);

  return (
    <div>
      <style>{`
        .an-box { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; padding:14px 16px; margin-bottom:14px; }
        .an-box label { display:block; font-size:.7rem; font-weight:700; text-transform:uppercase; letter-spacing:.4px; color:#64748b; margin-bottom:4px; }
        .an-box input[type=text], .an-box input[type=date], .an-box textarea { width:100%; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px; font-size:.86rem; font-family:inherit; background:#fff; }
        .an-grid { display:grid; grid-template-columns:2fr 1fr 1fr; gap:12px; margin-bottom:10px; }
        .an-item { background:#fff; border:1px solid var(--brand-soft-2); border-radius:12px; padding:12px 16px; margin-bottom:10px; display:flex; gap:14px; align-items:flex-start; }
        .an-item h4 { margin:0 0 3px; font-size:.92rem; } .an-item p { margin:0; color:#64748b; font-size:.84rem; white-space:pre-wrap; }
        .an-meta { font-size:.74rem; color:#94a3b8; margin-top:6px; }
        .an-pill { font-size:.66rem; font-weight:700; padding:2px 8px; border-radius:20px; margin-left:8px; vertical-align:middle; }
        .an-b { height:28px; padding:0 11px; border-radius:7px; border:1px solid #e2e8f0; background:#fff; font-size:.75rem; font-weight:600; color:#475569; cursor:pointer; }
        .an-b:hover:not(:disabled) { border-color:var(--brand-line); color:var(--brand-dark); background:var(--brand-soft); }
        .an-b.del:hover:not(:disabled) { border-color:#fecaca; color:#b91c1c; background:#fef2f2; }
        @media (max-width:700px) { .an-grid { grid-template-columns:1fr; } }
      `}</style>
      <div className="ph">
        <div>
          <h1>Announcements</h1>
          <p>Post a notice for all employees. It shows on their home page between the start and end date you choose.</p>
        </div>
      </div>

      <form onSubmit={save} className="an-box">
        <div className="an-grid">
          <div><label htmlFor="an-title">Title</label><input id="an-title" type="text" maxLength={150} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} placeholder="e.g. Office closed on Friday" /></div>
          <div><label htmlFor="an-start">Show from (optional)</label><input id="an-start" type="date" value={f.starts_on} onChange={e => setF({ ...f, starts_on: e.target.value })} /></div>
          <div><label htmlFor="an-end">Show until (optional)</label><input id="an-end" type="date" value={f.expires_on} onChange={e => setF({ ...f, expires_on: e.target.value })} /></div>
        </div>
        <label>Who is it for?</label>
        <div style={{ display: 'flex', gap: 16, margin: '2px 0 8px', flexWrap: 'wrap' }}>
          {[['all', 'All employees'], ['selected', 'Particular employees']].map(([k, l]) => (
            <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, textTransform: 'none', fontSize: '.86rem', color: '#334155', fontWeight: 600 }}>
              <input type="radio" name="an-aud" checked={f.audience_mode === k} onChange={() => setF({ ...f, audience_mode: k })} /> {l}
            </label>
          ))}
        </div>
        {f.audience_mode === 'selected' && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
              {f.people.map(p => <span key={p.id} className="an-pill" style={{ background: 'var(--brand-soft)', color: 'var(--brand-dark)', margin: 0, padding: '3px 10px', fontSize: '.76rem' }}>{p.name}{p.code ? ` (${p.code})` : ''} <button type="button" aria-label="Remove" onClick={() => setF({ ...f, people: f.people.filter(x => x.id !== p.id), audience: f.audience.filter(x => x !== p.id) })} style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'inherit' }}>&times;</button></span>)}
            </div>
            <div style={{ position: 'relative', maxWidth: 360 }}>
              <input type="text" value={q} onChange={e => setQ(e.target.value)} placeholder="Type a name or employee code to add" />
              {found.length > 0 && <div style={{ position: 'absolute', zIndex: 6, left: 0, right: 0, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, marginTop: 4, boxShadow: '0 8px 24px rgba(15,23,42,.12)' }}>
                {found.filter(p => !f.audience.includes(String(p.id))).map(p => <div key={p.id} onClick={() => { setF({ ...f, audience: [...f.audience, String(p.id)], people: [...f.people, { id: String(p.id), name: p.full_name, code: p.emp_code }] }); setQ(''); setFound([]); }} style={{ padding: '7px 12px', cursor: 'pointer', borderTop: '1px solid #f1f5f9', fontSize: '.84rem', textTransform: 'none', color: '#0f172a' }}><b>{p.full_name}</b> <span style={{ color: '#94a3b8' }}>({p.emp_code})</span></div>)}
              </div>}
            </div>
          </div>
        )}
        <label htmlFor="an-body">Details (optional)</label>
        <textarea id="an-body" rows={4} maxLength={5000} value={f.body} onChange={e => setF({ ...f, body: e.target.value })} placeholder={'Write the details. A web address becomes a link. For a link with your own words write [Open the form](https://example.com)'} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, textTransform: 'none', fontSize: '.84rem', color: '#334155', fontWeight: 500 }}>
            <input type="checkbox" checked={f.is_pinned} onChange={e => setF({ ...f, is_pinned: e.target.checked })} /> Pin to the top
          </label>
          {!f.id && <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, textTransform: 'none', fontSize: '.84rem', color: '#334155', fontWeight: 500 }}>
            <input type="checkbox" checked={!!f.send_mail} onChange={e => setF({ ...f, send_mail: e.target.checked })} /> Also email it {f.audience_mode === 'selected' ? 'to the employees picked' : `to all employees${people != null ? ` (${people} with an email address)` : ''}`}
          </label>}
          <span style={{ flex: 1 }} />
          {f.id && <button type="button" className="btn-o" onClick={() => setF(EMPTY)}>Cancel edit</button>}
          <button type="submit" className="btn-p" disabled={busy || !f.title.trim()}>{f.id ? 'Save changes' : 'Post announcement'}</button>
        </div>
      </form>

      {loading ? <div style={{ color: '#94a3b8', padding: 20 }}>Loading...</div>
        : rows.length === 0 ? <div style={{ color: '#94a3b8', padding: 20, textAlign: 'center' }}>No announcements yet.</div>
        : rows.map(n => {
          const [label, color, bg] = state(n);
          return (
            <div key={n.id} className="an-item">
              <div style={{ flex: 1, minWidth: 0 }}>
                <h4>{n.title}{n.is_pinned ? <span className="an-pill" style={{ background: 'var(--brand)', color: '#fff' }}>Pinned</span> : null}<span className="an-pill" style={{ background: bg, color }}>{label}</span></h4>
                {n.body && <p dangerouslySetInnerHTML={{ __html: textToHtml(n.body) }} />}
                <div className="an-meta">For {(() => { try { const a = n.audience ? JSON.parse(n.audience) : []; return a.length ? `${a.length} employee${a.length === 1 ? '' : 's'}` : 'all employees'; } catch { return 'all employees'; } })()} &middot; Posted by {n.created_by || 'HR'} &middot; {localYmd(n.created_at)}{n.starts_on ? ` · from ${n.starts_on}` : ''}{n.expires_on ? ` · until ${n.expires_on}` : ''}</div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="an-b" disabled={busy} onClick={() => edit(n)}>Edit</button>
                <button className="an-b del" disabled={busy} onClick={() => remove(n)}>Remove</button>
              </div>
            </div>
          );
        })}
    </div>
  );
}

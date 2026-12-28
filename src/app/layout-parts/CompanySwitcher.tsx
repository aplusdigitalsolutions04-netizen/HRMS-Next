'use client';
import { useState, useEffect, useRef } from 'react';
import { applyCompanyTheme } from '@/lib/company-theme';

// The company picker in the header. It shows only when the person may work in more than one company. Choosing one asks the server
// for a new sign-in token for that company (/api/auth/switch-company), keeps it, and reloads the page, so everything shown is that company's.
// It is a drawn list (not the browser's own select) so the names are readable in both the light and the dark theme.
const CSS = `
.co-sw { position: relative; }
.co-sw-btn { display: flex; align-items: center; gap: 8px; height: 36px; max-width: 280px; padding: 0 12px; border-radius: 10px; cursor: pointer;
  border: 1px solid var(--border, rgba(128,128,128,.4)); background: var(--bg-secondary, #fff); color: var(--text-main, #0f172a); font-size: .84rem; font-weight: 600; }
.co-sw-btn span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.co-sw-btn:disabled { opacity: .6; cursor: wait; }
.co-sw-menu { position: absolute; top: 42px; right: 0; min-width: 240px; max-width: 340px; z-index: 1200; padding: 6px; border-radius: 12px;
  border: 1px solid var(--border, rgba(128,128,128,.4)); background: var(--bg-secondary, #fff); box-shadow: 0 12px 30px rgba(0,0,0,.28); }
.co-sw-head { padding: 6px 10px 4px; font-size: .68rem; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: var(--text-muted, #64748b); }
.co-sw-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; text-align: left; padding: 9px 10px; border: 0; border-radius: 8px;
  background: transparent; color: var(--text-main, #0f172a); font-size: .85rem; font-weight: 500; cursor: pointer; }
.co-sw-item:hover { background: var(--bg-primary, var(--brand-tint)); }
.co-sw-item.on { font-weight: 700; background: var(--bg-primary, var(--brand-tint)); }
`;

export default function CompanySwitcher() {
  const [cos, setCos] = useState<{ id: string; name: string }[]>([]);
  const [cur, setCur] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tok = sessionStorage.getItem('token');
    if (!tok) return;
    fetch('/api/companies', { headers: { Authorization: 'Bearer ' + tok } }).then(r => r.json()).then(d => {
      if (d && Array.isArray(d.companies)) { setCos(d.companies); setCur(d.current || ''); applyCompanyTheme(d.theme || ''); }
    }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (cos.length === 0) return null;
  const name = cos.find(c => c.id === cur)?.name || cos[0].name || 'Company';
  // one company only: its name is shown, nothing to pick
  if (cos.length === 1) return (<div className="co-sw"><style>{CSS}</style><div className="co-sw-btn" style={{ cursor: 'default' }} title={name}><span>{name}</span></div></div>);
  const change = async (id: string) => {
    setOpen(false);
    if (id === cur) return;
    setBusy(true);
    try {
      const r = await fetch('/api/auth/switch-company', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token'), 'Content-Type': 'application/json' }, body: JSON.stringify({ company_id: id }) });
      const d = await r.json();
      if (!r.ok || !d.access_token) throw new Error(d.detail || 'Could not switch the company');
      sessionStorage.setItem('token', d.access_token);
      window.location.reload();
    } catch { setBusy(false); }
  };
  return (
    <div className="co-sw" ref={ref}>
      <style>{CSS}</style>
      <button type="button" className="co-sw-btn" disabled={busy} onClick={() => setOpen(o => !o)} aria-haspopup="listbox" aria-expanded={open} title={busy ? 'Switching company...' : name}>
        <span>{busy ? 'Switching...' : name}</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="co-sw-menu" role="listbox">
          <div className="co-sw-head">Company</div>
          {cos.map(c => (
            <button type="button" key={c.id} role="option" aria-selected={c.id === cur} className={`co-sw-item${c.id === cur ? ' on' : ''}`} onClick={() => change(c.id)}>
              <span>{c.name}</span>
              {c.id === cur && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

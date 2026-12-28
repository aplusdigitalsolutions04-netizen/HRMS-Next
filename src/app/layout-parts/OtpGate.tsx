'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// The second step of the sign-in (email code). The sign-in page asks /api/token as before; when the server answers that a code was mailed,
// the fetch hook in ClientLayout calls window.__askOtp(answer). The step is drawn inside the sign-in page, in place of its form and with its
// own styles (.ap-*), and gives the finished sign-in back to the page as if /api/token had answered it, so the page itself needs no change.
const CSS = `
.ap-form[data-otp] > :not(.otp-step):not(.ap-mini):not(.ap-secure) { display: none !important; }
.otp-step .ap-in input { text-align: center; letter-spacing: 10px; font-size: 22px; font-weight: 700; height: 54px; }
.otp-step .ap-submit { margin-top: 16px; }
.otp-step .ap-submit:disabled { cursor: default; opacity: .6; }
.otp-step .ap-link:disabled { color: var(--muted); cursor: default; text-decoration: none; }
.otp-ok { margin: 0 0 16px; font-size: 12.5px; color: #4d8a3a; font-weight: 600; }
`;
type Ask = { challenge: string; email_masked: string; minutes: number };

export default function OtpGate() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const done = useRef<((r: Response | null) => void) | null>(null);

  useEffect(() => {
    (window as any).__askOtp = (data: Ask) => new Promise<Response | null>((res) => { done.current = res; setCode(''); setErr(''); setMsg(''); setWait(60); setAsk(data); });
    return () => { delete (window as any).__askOtp; };
  }, []);
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(w => w - 1), 1000); return () => clearTimeout(t); }, [wait]);
  // a place for the step inside the sign-in page's form column, just above its "Protected workspace" line
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const form = ask ? document.querySelector<HTMLElement>('.ap-form') : null;
    if (!form) return;
    const el = document.createElement('div');
    el.className = 'otp-step';
    form.insertBefore(el, form.querySelector(':scope > .ap-secure'));
    form.dataset.otp = '1';
    setHost(el);
    return () => { delete form.dataset.otp; el.remove(); setHost(null); };
  }, [ask]);
  if (!ask || !host) return null;
  const finish = (r: Response | null) => { const d = done.current; done.current = null; setAsk(null); d && d(r); };
  const verify = async () => {
    if (!/^\d{6}$/.test(code)) { setErr('Type the 6-digit code'); return; }
    setBusy(true); setErr('');
    try {
      const r = await fetch('/api/token/otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challenge: ask.challenge, code }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { finish(new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } })); return; }
      setErr(d.detail || 'Wrong code');
      if (r.status === 410 || r.status === 429) setTimeout(() => finish(new Response(JSON.stringify({ detail: d.detail || 'Please sign in again.' }), { status: 401, headers: { 'Content-Type': 'application/json' } })), 1500);
    } catch { setErr('Could not reach the server.'); }
    setBusy(false);
  };
  const resend = async () => {
    setErr(''); setMsg('');
    const r = await fetch('/api/token/otp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challenge: ask.challenge, resend: true }) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { setMsg('A new code has been sent.'); setWait(60); } else setErr(d.detail || 'Could not send a new code');
  };
  return createPortal(
    <>
      <style>{CSS}</style>
      <h2>Enter the sign-in code</h2>
      <p className="ap-sub">A 6-digit code was sent to <b>{ask.email_masked}</b>. It is valid for {ask.minutes} minutes.</p>
      {err && <div className="ap-err" role="alert"><span>{err}</span></div>}
      {!err && msg && <p className="otp-ok" role="status">{msg}</p>}
      <form onSubmit={(e) => { e.preventDefault(); verify(); }}>
        <div className="ap-field">
          <label htmlFor="otpCode">Sign-in code</label>
          <div className="ap-in"><input id="otpCode" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} /></div>
        </div>
        <button type="submit" className="ap-submit" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Verify and sign in'}</button>
        <div className="ap-opts">
          <button type="button" className="ap-link" onClick={() => finish(new Response(JSON.stringify({ detail: 'Sign-in cancelled' }), { status: 401, headers: { 'Content-Type': 'application/json' } }))}>Back to login</button>
          <button type="button" className="ap-link" onClick={resend} disabled={wait > 0}>{wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}</button>
        </div>
      </form>
    </>,
    host,
  );
}

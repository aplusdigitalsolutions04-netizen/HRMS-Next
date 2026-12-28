import React, { useState, useEffect, useCallback } from 'react';
import Swal from 'sweetalert2';
import { API, auth, SettingsCard } from './shared';

// Settings > AI & Tokens (Admin): the API keys of AI services and how many tokens were used, for what and by whom.
const PRESETS = {
  OpenAI: { base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  'Google Gemini': { base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
  Groq: { base_url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  OpenRouter: { base_url: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  Other: { base_url: '', model: '' },
};
const num = (n) => Number(n || 0).toLocaleString('en-IN');
// small amounts are shown with more places, so that they do not look like nothing
const places = (v) => (v && v < 1 ? 4 : 2);
const EMPTY = { id: '', name: '', base_url: '', model: '', api_key: '' };

function Table({ title, head, rows, empty }) {
  return (
    <div style={{ marginTop: 18 }}>
      <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>{title}</h4>
      <div style={{ overflowX: 'auto' }}>
        <table className="ai-t">
          <thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.length ? rows : <tr><td colSpan={head.length} style={{ textAlign: 'center', color: '#94a3b8' }}>{empty}</td></tr>}</tbody>
        </table>
      </div>
    </div>
  );
}

export default function AiSettings() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [form, setForm] = useState(null); // null: the form is closed
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useState({}); // model -> { input, output } as typed
  const [rate, setRate] = useState(null);

  const load = useCallback((r = range) => {
    const q = new URLSearchParams(Object.entries(r).filter(([, v]) => v));
    fetch(`${API}/settings/ai?${q}`, { headers: auth() }).then(async x => { const d = await x.json().catch(() => ({})); if (!x.ok) throw new Error(d.detail || 'Could not load'); return d; })
      .then(d => { setData(d); setErr(''); }).catch(e => setErr(e.message));
  }, [range]);
  useEffect(() => { load(); }, []);

  const call = async (method, body, query = '') => {
    setBusy(true);
    try {
      const r = await fetch(`${API}/settings/ai${query}`, { method, headers: { ...auth(), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || 'Failed');
      Swal.fire({ icon: 'success', title: d.message, timer: 1500, showConfirmButton: false });
      return true;
    } catch (e) { Swal.fire({ icon: 'error', title: 'Error', text: e.message }); return false; }
    finally { setBusy(false); load(); }
  };
  const save = async (e) => { e.preventDefault(); if (await call('POST', form)) setForm(null); };
  const remove = async (p) => {
    const x = await Swal.fire({ icon: 'warning', title: `Delete ${p.name}?`, text: 'The API key is removed. The tokens already counted stay.', showCancelButton: true, confirmButtonText: 'Delete', confirmButtonColor: '#dc2626' });
    if (x.isConfirmed) call('DELETE', null, `?id=${p.id}`);
  };
  const setDate = (k) => (e) => { const r = { from: range.from || data.from, to: range.to || data.to, [k]: e.target.value }; setRange(r); load(r); };

  if (err) return <SettingsCard title="AI & Tokens"><p style={{ color: '#b91c1c' }}>{err}</p></SettingsCard>;
  if (!data) return <SettingsCard title="AI & Tokens"><p>Loading...</p></SettingsCard>;
  const active = data.providers.find(p => p.is_active);
  const money = (usd) => {
    const v = Number(usd || 0);
    const d = '$' + v.toFixed(places(v));
    return data.usd_inr ? `₹${(v * data.usd_inr).toFixed(places(v * data.usd_inr))} (${d})` : d;
  };
  const price = (p, k) => edits[p.model]?.[k] ?? (p[k] ?? '');
  const summary = (list) => list.map(r => (
    <tr key={r.name}><td>{r.name}</td><td>{num(r.calls)}{Number(r.failed) > 0 && <span style={{ color: '#b91c1c' }}> ({num(r.failed)} failed)</span>}</td><td>{num(r.input)}</td><td>{num(r.output)}</td><td><b>{num(r.total)}</b></td><td><b>{money(r.cost)}</b>{Number(r.unpriced) > 0 && <span style={{ color: '#b45309' }}> + rate not set</span>}</td></tr>
  ));
  const HEAD = (first) => [first, 'Calls', 'Input tokens', 'Output tokens', 'Total tokens', 'Money'];

  return (
    <>
      <style>{`
        .ai-t{width:100%;border-collapse:collapse;font-size:13px}.ai-t th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:#64748b;background:#f8fafc;padding:8px 10px;white-space:nowrap}
        .ai-t td{padding:8px 10px;border-bottom:1px solid #f1f5f9;vertical-align:top}
        .ai-b{height:30px;padding:0 10px;border-radius:8px;border:1px solid #e2e8f0;background:#fff;font-size:12px;font-weight:600;color:#475569;cursor:pointer;margin-right:6px}
        .ai-b.pri{background:var(--brand);border-color:var(--brand);color:#fff}
        .ai-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}.ai-cards>div{border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px}
        .ai-cards span{font-size:12px;color:#64748b}.ai-cards b{display:block;font-size:22px;margin-top:2px}
        .ai-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-top:12px}
      `}</style>

      <SettingsCard title="AI API keys" desc="The services that read resumes and email template files. One of them is in use at a time."
        actions={<button type="button" className="ai-b pri" onClick={() => setForm({ ...EMPTY, ...PRESETS.OpenAI, name: 'OpenAI' })}>+ Add API key</button>}>
        <div style={{ overflowX: 'auto' }}>
          <table className="ai-t">
            <thead><tr><th>Name</th><th>Model</th><th>API key</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {data.server_key && (
                <tr><td>Server key (.env)</td><td>Set in Rules &amp; Limits</td><td>Kept on the server</td><td>{!active ? <b style={{ color: '#15803d' }}>In use</b> : 'Not used'}</td>
                  <td>{active && <button type="button" className="ai-b" disabled={busy} onClick={() => call('POST', { action: 'use', id: '' })}>Use this</button>}<button type="button" className="ai-b" disabled={busy || !!active} onClick={() => call('POST', { action: 'test' })}>Test</button></td></tr>
              )}
              {data.providers.map(p => (
                <tr key={p.id}><td>{p.name}<div style={{ fontSize: 11.5, color: '#94a3b8' }}>{p.base_url}</div></td><td>{p.model}</td><td>•••• {p.key_end}</td>
                  <td>{p.is_active ? <b style={{ color: '#15803d' }}>In use</b> : 'Not used'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {!p.is_active && <button type="button" className="ai-b" disabled={busy} onClick={() => call('POST', { action: 'use', id: p.id })}>Use this</button>}
                    <button type="button" className="ai-b" disabled={busy} onClick={() => call('POST', { action: 'test', id: p.id })}>Test</button>
                    <button type="button" className="ai-b" onClick={() => setForm({ id: p.id, name: p.name, base_url: p.base_url, model: p.model, api_key: '' })}>Edit</button>
                    <button type="button" className="ai-b" style={{ color: '#b91c1c' }} disabled={busy} onClick={() => remove(p)}>Delete</button>
                  </td></tr>
              ))}
              {!data.server_key && !data.providers.length && <tr><td colSpan="5" style={{ textAlign: 'center', color: '#94a3b8' }}>No API key yet. Add one to use resume reading.</td></tr>}
            </tbody>
          </table>
        </div>
        {form && (
          <form className="ai-form" onSubmit={save}>
            {!form.id && (
              <div><label className="premium-label">Service</label>
                <select className="settings-input" onChange={e => setForm(f => ({ ...f, ...PRESETS[e.target.value], name: e.target.value === 'Other' ? '' : e.target.value }))}>
                  {Object.keys(PRESETS).map(k => <option key={k}>{k}</option>)}
                </select></div>
            )}
            <div><label className="premium-label">Name</label><input className="settings-input" value={form.name} maxLength={80} required onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></div>
            <div><label className="premium-label">API address</label><input className="settings-input" value={form.base_url} placeholder="https://..." required onChange={e => setForm(f => ({ ...f, base_url: e.target.value }))} /></div>
            <div><label className="premium-label">Model name</label><input className="settings-input" value={form.model} maxLength={100} required onChange={e => setForm(f => ({ ...f, model: e.target.value }))} /></div>
            <div><label className="premium-label">API key</label><input className="settings-input" type="password" autoComplete="new-password" value={form.api_key} placeholder={form.id ? 'Leave empty to keep it' : 'Paste the key'} onChange={e => setForm(f => ({ ...f, api_key: e.target.value }))} /></div>
            <div style={{ alignSelf: 'end' }}><button type="submit" className="ai-b pri" disabled={busy}>Save</button><button type="button" className="ai-b" onClick={() => setForm(null)}>Cancel</button></div>
          </form>
        )}
      </SettingsCard>

      <SettingsCard title="Rates" desc="What the service charges in US dollars for 10 lakh (1 million) tokens. Take it from the price page of the service and keep it up to date.">
        <div style={{ overflowX: 'auto' }}>
          <table className="ai-t">
            <thead><tr><th>Model</th><th>Input ($)</th><th>Output ($)</th><th></th></tr></thead>
            <tbody>{data.prices.map(p => (
              <tr key={p.model}><td>{p.model}</td>
                {['input', 'output'].map(k => <td key={k}><input type="number" min="0" step="any" className="settings-input" style={{ width: 120 }} aria-label={`${p.model} ${k} rate`} placeholder="Not set" value={price(p, k)} onChange={e => setEdits(x => ({ ...x, [p.model]: { input: price(p, 'input'), output: price(p, 'output'), [k]: e.target.value } }))} /></td>)}
                <td><button type="button" className="ai-b" disabled={busy || !edits[p.model]} onClick={async () => { if (await call('POST', { action: 'price', model: p.model, ...edits[p.model] })) setEdits(x => ({ ...x, [p.model]: undefined })); }}>Save</button></td></tr>
            ))}</tbody>
          </table>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 12, fontSize: 13 }}>
          <span>1 US dollar = ₹</span>
          <input type="number" min="0" step="any" className="settings-input" style={{ width: 120 }} aria-label="Rupees for one dollar" placeholder="Not set" value={rate ?? (data.usd_inr ?? '')} onChange={e => setRate(e.target.value)} />
          <button type="button" className="ai-b" disabled={busy || rate === null} onClick={async () => { if (await call('POST', { action: 'rate', usd_inr: rate })) setRate(null); }}>Save</button>
          <span style={{ color: '#94a3b8' }}>Type today's rate to see the money in rupees too.</span>
        </div>
      </SettingsCard>

      <SettingsCard title="Tokens and money used" desc="Counted for every AI call made from this portal. The money is worked out from the rates above; the bill of the service is the final figure.">
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <label style={{ fontSize: 13 }}>From <input type="date" className="settings-input" value={range.from || data.from} onChange={setDate('from')} /></label>
          <label style={{ fontSize: 13 }}>To <input type="date" className="settings-input" value={range.to || data.to} onChange={setDate('to')} /></label>
        </div>
        <div className="ai-cards">
          <div><span>Money used (estimate)</span><b>{money(data.total.cost)}</b>{Number(data.total.unpriced) > 0 && <span style={{ color: '#b45309' }}>{num(data.total.unpriced)} call(s) without a rate</span>}</div>
          <div><span>Total tokens</span><b>{num(data.total.total)}</b></div>
          <div><span>Input tokens</span><b>{num(data.total.input)}</b></div>
          <div><span>Output tokens</span><b>{num(data.total.output)}</b></div>
          <div><span>Calls</span><b>{num(data.total.calls)}</b></div>
          <div><span>Failed calls</span><b>{num(data.total.failed)}</b></div>
        </div>
        <Table title="Where the tokens were used" head={HEAD('Work')} rows={summary(data.by_feature)} empty="Nothing in these dates" />
        <Table title="By service and model" head={HEAD('Service - model')} rows={summary(data.by_model)} empty="Nothing in these dates" />
        <Table title="By person" head={HEAD('Person')} rows={summary(data.by_user)} empty="Nothing in these dates" />
        <Table title="Last 50 calls" head={['When', 'Work', 'Model', 'Person', 'Tokens', 'Money', 'Result']} empty="Nothing in these dates"
          rows={data.recent.map(r => <tr key={r.id}><td style={{ whiteSpace: 'nowrap' }}>{r.at}</td><td>{r.feature}</td><td>{r.model}</td><td>{r.user_email || '-'}</td><td>{num(r.total)}</td><td>{r.cost === null ? '-' : money(r.cost)}</td><td>{r.ok ? 'Done' : <span style={{ color: '#b91c1c' }} title={r.error || ''}>Failed</span>}</td></tr>)} />
      </SettingsCard>
    </>
  );
}

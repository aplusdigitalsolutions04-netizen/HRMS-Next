import React, { useState } from 'react';

// What goes with an asset: other items (serial number only when there is one), mail IDs with passwords, device PIN / password.
// `rows` is one list of { id?, kind, name, serial_no, secret, has_secret }.
const inp = { height: 36, padding: '0 10px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 13, outline: 'none', width: '100%', minWidth: 0, boxSizing: 'border-box', fontFamily: 'inherit', background: '#fff' };
const btn = { height: 36, padding: '0 10px', borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', fontSize: 12, fontWeight: 600, color: '#475569', cursor: 'pointer', flexShrink: 0 };

const SECTIONS = [
  { kind: 'item', title: 'Items given with it', add: 'Add item', name: 'Item name, e.g. Charger', other: 'Serial number (only if it has one)' },
  { kind: 'mail', title: 'Mail IDs', add: 'Add mail ID', name: 'Mail ID', other: 'Password' },
  { kind: 'device', title: 'Device PIN / password', add: 'Add PIN or password', name: 'For what, e.g. Laptop start PIN', other: 'PIN or password' },
];

export default function HandoverFields({ rows, onChange, readOnly, reveal }) {
  const [shown, setShown] = useState({});   // row key -> true: the password is visible
  const set = (key, patch) => onChange(rows.map(r => (r.key === key ? { ...r, ...patch } : r)));
  const show = async (r) => {
    // a saved password is fetched only when asked for
    if (!shown[r.key] && !r.secret && r.has_secret && reveal) {
      const value = await reveal(r.id);
      if (value === null) return;
      set(r.key, { secret: value });
    }
    setShown(s => ({ ...s, [r.key]: !s[r.key] }));
  };
  return (
    <div>
      {SECTIONS.map(s => {
        const list = rows.filter(r => r.kind === s.kind);
        return (
          <div key={s.kind} style={{ marginBottom: 12, border: '1px solid #eef2f7', borderRadius: 10, padding: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <b style={{ fontSize: 13, color: '#0f172a' }}>{s.title}</b>
              {!readOnly && <button type="button" style={{ ...btn, height: 28 }} onClick={() => onChange([...rows, { key: `n${Date.now()}${Math.random()}`, kind: s.kind, name: '', serial_no: '', secret: '' }])}>+ {s.add}</button>}
            </div>
            {list.length === 0 && <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>Nothing added</div>}
            {list.map(r => (
              <div key={r.key} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input style={inp} value={r.name} maxLength={150} readOnly={readOnly} placeholder={s.name} aria-label={s.name} autoComplete="off" onChange={e => set(r.key, { name: e.target.value })} />
                {s.kind === 'item'
                  ? <input style={inp} value={r.serial_no || ''} maxLength={120} readOnly={readOnly} placeholder={readOnly ? 'No serial number' : s.other} aria-label="Serial number" autoComplete="off" onChange={e => set(r.key, { serial_no: e.target.value })} />
                  : <>
                    <input style={inp} type={shown[r.key] ? 'text' : 'password'} value={r.secret || ''} maxLength={200} readOnly={readOnly}
                      placeholder={r.has_secret ? 'Saved (leave empty to keep it)' : s.other} aria-label={s.other} autoComplete="new-password" onChange={e => set(r.key, { secret: e.target.value })} />
                    {(!readOnly || (r.has_secret && reveal)) && <button type="button" style={btn} onClick={() => show(r)}>{shown[r.key] ? 'Hide' : 'Show'}</button>}
                  </>}
                {!readOnly && <button type="button" style={{ ...btn, color: '#b91c1c' }} aria-label="Remove" onClick={() => onChange(rows.filter(x => x.key !== r.key))}>&times;</button>}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

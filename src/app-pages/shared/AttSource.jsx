import React from 'react';

// Where an attendance day came from. Nothing is shown for days the attendance system made (punch, upload, sync).
const KINDS = {
    manual:     { label: 'Manual entry by HR', bg: '#fef3c7', c: '#92400e', tip: 'Entered or changed by HR' },
    correction: { label: 'Correction', bg: '#dbeafe', c: '#1d4ed8', tip: 'Employee correction request, approved' },
    leave:      { label: 'Leave',      bg: '#f3e8ff', c: '#7e22ce', tip: 'Made by an approved leave request' },
    wfh:        { label: 'WFH',        bg: '#ccfdf5', c: '#0f766e', tip: 'Made by an approved Work From Home request' },
};

export function SourceTag({ source, style }) {
    const k = KINDS[source];
    if (!k) return null;
    return <span title={k.tip} style={{ background: k.bg, color: k.c, borderRadius: 50, padding: '1px 8px', fontSize: '.68rem', fontWeight: 700, whiteSpace: 'nowrap', display: 'inline-block', ...style }}>{k.label}</span>;
}

const part = (s) => (!s ? 'no record' : [s.in || s.out ? `${s.in || '--:--'} - ${s.out || '--:--'}` : null, s.status].filter(Boolean).join(' · ') || 'no record');
const when = (at) => { const [d, t] = String(at || '').split(' '); const [y, m, dd] = (d || '').split('-'); return d ? `${dd}-${m}-${y} ${t || ''}`.trim() : ''; };
const who = (b) => String(b || '').split('@')[0] || 'system';

// What the latest change did, in plain words, e.g. "Present → Half Day · IN punch without an OUT punch"; the full history is in the hover text.
const STATUS = { P: 'Present', A: 'Absent', HD: 'Half Day' };
const word = (s) => STATUS[s] || s || 'no status';
const times = (s) => (s && (s.in || s.out) ? `${s.in || '--:--'} - ${s.out || '--:--'}` : 'no punch');
const what = (c) => [
    times(c.from) !== times(c.to) ? `Time ${times(c.from)} → ${times(c.to)}` : null,
    (c.from?.status || null) !== (c.to?.status || null) ? `${word(c.from?.status)} → ${word(c.to?.status)}` : null,
].filter(Boolean).join(' · ') || 'Changed';

export function WasLine({ changes }) {
    if (!changes || changes.length === 0) return null;
    const last = changes[changes.length - 1];
    const tip = changes.map(c => `${when(c.at)}  ${who(c.by)}: ${part(c.from)}  →  ${part(c.to)}${c.reason ? `  (${c.reason})` : ''}`).join('\n');
    const by = who(last.by) === 'system' ? 'automatically' : `by ${who(last.by)}`;
    return (
        <div title={tip} style={{ fontSize: '.7rem', color: '#92400e', marginTop: 2, cursor: 'help', lineHeight: 1.45 }}>
            <div style={{ fontWeight: 600 }}>{what(last)}</div>
            {last.reason && <div>Reason: {last.reason}</div>}
            <div style={{ color: '#a16207' }}>Changed {by} on {when(last.at).slice(0, 16)}{changes.length > 1 ? ` · ${changes.length - 1} earlier change${changes.length > 2 ? 's' : ''}` : ''}</div>
        </div>
    );
}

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

// "Was: 10:05 - 18:10 · A" for the latest change; the full history is in the hover text.
export function WasLine({ changes }) {
    if (!changes || changes.length === 0) return null;
    const last = changes[changes.length - 1];
    const tip = changes.map(c => `${when(c.at)}  ${who(c.by)}: ${part(c.from)}  →  ${part(c.to)}${c.reason ? `  (${c.reason})` : ''}`).join('\n');
    return (
        <div title={tip} style={{ fontSize: '.7rem', color: '#92400e', marginTop: 2, whiteSpace: 'nowrap', cursor: 'help' }}>
            Was: {part(last.from)} &rarr; now: {part(last.to)} <span style={{ color: '#a16207' }}>({who(last.by)}, {when(last.at).slice(0, 16)})</span>{changes.length > 1 ? ` +${changes.length - 1} earlier` : ''}
        </div>
    );
}

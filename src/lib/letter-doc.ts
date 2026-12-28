// The rich document of a letter (what the Word-like editor on the Letters page writes). It is a TipTap / ProseMirror document stored as JSON text:
//   { "type": "doc", "content": [ paragraph, heading, bulletList, orderedList, table, image, horizontalRule, pageBreak, signatureMark ... ] }
// Both the editor and the PDF read it. A letter written before the editor existed is plain text with simple marks (see letter-markup.ts);
// docFromMarkup turns such a text into a document so it can be opened in the editor, and the PDF still draws the old texts as they were.
import { parseLetter, Block, Run, LetterLine } from './letter-markup';

export type DocNode = { type: string; attrs?: Record<string, any>; content?: DocNode[]; marks?: { type: string; attrs?: any }[]; text?: string };

export const isDocBody = (s: any): boolean => typeof s === 'string' && /^\s*\{\s*"type"\s*:\s*"doc"/.test(s);
export function parseDoc(body: any): DocNode | null {
  try { const d = typeof body === 'string' ? JSON.parse(body) : body; return d && d.type === 'doc' && Array.isArray(d.content) ? d : null; } catch { return null; }
}
export const emptyDoc = (): DocNode => ({ type: 'doc', content: [{ type: 'paragraph' }] });

const text = (t: string, marks?: { type: string }[]): DocNode => ({ type: 'text', text: t, ...(marks && marks.length ? { marks } : {}) });
function runNodes(runs: Run[]): DocNode[] {
  return runs.filter(r => r.text).map(r => {
    const marks: { type: string }[] = [];
    if (r.bold) marks.push({ type: 'bold' });
    if (r.italic) marks.push({ type: 'italic' });
    if (r.underline) marks.push({ type: 'underline' });
    return text(r.text, marks);
  });
}
const para = (runs: Run[], align?: string): DocNode => ({ type: 'paragraph', ...(align && align !== 'left' ? { attrs: { textAlign: align } } : {}), ...(runs.length ? { content: runNodes(runs) } : {}) });

function tableNode(rows: Run[][][]): DocNode {
  return {
    type: 'table',
    content: rows.map((cells, ri) => ({
      type: 'tableRow',
      content: cells.map(c => ({ type: ri === 0 ? 'tableHeader' : 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [para(c, 'center')] })),
    })),
  };
}

// An old letter text (marks like **bold**, | tables |, <pagebreak>) as a document.
export function docFromMarkup(src: string): DocNode {
  const content: DocNode[] = [];
  for (const b of parseLetter(src) as Block[]) {
    if (b.type === 'break') { content.push({ type: 'pageBreak' }); continue; }
    if (b.type === 'signature') { content.push({ type: 'signatureMark' }); continue; }
    if (b.type === 'table') { content.push(tableNode(b.rows)); continue; }
    let list: DocNode | null = null;
    const closeList = () => { if (list) { content.push(list); list = null; } };
    for (const ln of b.lines as LetterLine[]) {
      if (ln.kind === 'bullet' || ln.kind === 'number') {
        const ordered = ln.kind === 'number';
        if (!list || (list.type === 'orderedList') !== ordered) { closeList(); list = ordered ? { type: 'orderedList', attrs: { start: parseInt(ln.label, 10) || 1 }, content: [] } : { type: 'bulletList', content: [] }; }
        list.content!.push({ type: 'listItem', content: [para(ln.runs, ln.align)] });
        continue;
      }
      closeList();
      if (ln.kind === 'heading') { content.push({ type: 'heading', attrs: { level: 2, textAlign: ln.align }, content: runNodes(ln.runs) }); continue; }
      if (ln.kind === 'rule') { content.push({ type: 'paragraph', content: [...runNodes(ln.runs), text('  ' + '_'.repeat(28))] }); continue; }
      content.push(para(ln.runs, ln.align));
    }
    closeList();
  }
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

const WORD = /\{\{\s*([a-z_]+)\s*\}\}/gi;
const plainOf = (n: DocNode): string => (n.type === 'text' ? n.text || '' : n.type === 'hardBreak' ? '\n' : (n.content || []).map(plainOf).join(''));
// the salary table of a letter: a block of its own (salaryTable), or an older paragraph that is only {{compensation_table}}
const isSalaryPara = (n: DocNode) => n.type === 'salaryTable' || (n.type === 'paragraph' && /^\s*\{\{\s*compensation_table\s*\}\}\s*$/i.test(plainOf(n)));
// older documents: the {{compensation_table}} paragraph becomes the salary table block
export function normalizeDoc(src: DocNode): DocNode {
  const walk = (n: DocNode): DocNode => (n.type === 'paragraph' && isSalaryPara(n) ? { type: 'salaryTable' } : n.content ? { ...n, content: n.content.map(walk) } : n);
  return walk(src);
}

// The words ({{name}}) of a document replaced by their values. A paragraph that is only {{compensation_table}} becomes the salary table.
// missing: the words that had no value.
// The reporting manager is optional: with none, the sentence, list point or table row that names one is left out of the letter.
const MANAGER = /\{\{\s*reporting_manager\s*\}\}/i;
const sentences = (s: string) => s.match(/[^.!?]*[.!?]+[\s"')*_]*|[^.!?]+$/g) || [];
export function dropManagerLines(text: string): string {
  if (!MANAGER.test(text)) return text;
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (!MANAGER.test(line)) { out.push(line); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) continue;
    const mark = /^(\s*(?:<(?:center|right|left)>\s?)?(?:- |\d{1,3}[.)]\s+|# )?)/.exec(line)![1];
    const kept = sentences(line.slice(mark.length)).filter(x => !MANAGER.test(x)).join('').trim();
    if (kept) out.push(mark + kept);
  }
  // numbered points are typed, so they are counted again
  let n = 0;
  return out.map(l => { const m = /^(\s*)(\d{1,3})([.)]\s+)/.exec(l); if (!m) { if (l.trim()) n = 0; return l; } n = n ? n + 1 : Number(m[2]); return m[1] + n + m[3] + l.slice(m[0].length); }).join('\n');
}
const textOf = (n: DocNode): string => (n.type === 'text' ? String(n.text || '') : (n.content || []).map(textOf).join(n.type === 'tableRow' ? ' ' : ''));
function dropManagerNodes(n: DocNode): DocNode | null {
  if (!MANAGER.test(textOf(n))) return n;
  if (n.type === 'tableRow') return null;
  if (n.type === 'paragraph' || n.type === 'heading') {
    const lines: DocNode[][] = [[]];
    for (const c of n.content || []) { if (c.type === 'hardBreak') lines.push([]); else lines[lines.length - 1].push(c); }
    const kept: DocNode[][] = [];
    for (const runs of lines) {
      const full = runs.map(r => String(r.text || '')).join('');
      if (!MANAGER.test(full)) { kept.push(runs); continue; }
      // the characters of the sentences that stay, cut out of the runs so their bold / italic is kept
      let at = 0; const ranges: [number, number][] = [];
      for (const s of sentences(full)) { if (!MANAGER.test(s)) ranges.push([at, at + s.length]); at += s.length; }
      let pos = 0;
      const left = runs.map(r => { const t = String(r.text || ''), from = pos; pos += t.length; return { ...r, text: ranges.map(([a, b]) => t.slice(Math.max(0, a - from), Math.max(0, b - from))).join('') }; }).filter(r => r.text);
      if (left.length) kept.push(left);
    }
    if (!kept.length) return null;
    return { ...n, content: kept.flatMap((runs, i) => (i ? [{ type: 'hardBreak' }, ...runs] : runs)) };
  }
  const content = (n.content || []).map(dropManagerNodes).filter(Boolean) as DocNode[];
  return content.length || n.type === 'doc' ? { ...n, content } : null;
}

export function fillDoc(src: DocNode, vars: Record<string, string>, keepMissing = false): { doc: DocNode; missing: string[] } {
  const missing = new Set<string>();
  const valueOf = (k: string) => { const key = k.toLowerCase(); const v = vars[key]; if (v === undefined || v === '') { missing.add(key); return keepMissing ? `{{${key}}}` : ''; } return v; };
  const fillText = (n: DocNode): DocNode[] => {
    const t = String(n.text || '');
    if (!WORD.test(t)) { WORD.lastIndex = 0; return [n]; }
    WORD.lastIndex = 0;
    const filled = t.replace(WORD, (_m, k) => valueOf(k));
    // a value with new lines (an address) becomes lines inside the paragraph
    const parts = filled.split('\n'), out: DocNode[] = [];
    parts.forEach((p, i) => { if (i > 0) out.push({ type: 'hardBreak' }); if (p) out.push({ ...n, text: p }); });
    return out;
  };
  const walk = (n: DocNode): DocNode[] => {
    if (n.type === 'text') return fillText(n);
    if (isSalaryPara(n)) {
      const markup = vars['compensation_table'];
      if (!markup) { missing.add('compensation_table'); return keepMissing ? [n] : []; }
      return (docFromMarkup(markup).content || []).filter(x => x.type === 'table');
    }
    const copy: DocNode = { ...n };
    if (n.content) copy.content = n.content.flatMap(walk);
    return [copy];
  };
  const source = vars.reporting_manager === '' && !keepMissing ? dropManagerNodes(src)! : src;
  const content = (source.content || []).flatMap(walk);
  return { doc: { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }, missing: [...missing] };
}

// the words a document uses
export function wordsIn(src: DocNode): string[] {
  const set = new Set<string>();
  const walk = (n: DocNode) => { if (n.type === 'salaryTable') set.add('compensation_table'); if (n.type === 'text') for (const m of String(n.text || '').matchAll(WORD)) set.add(m[1].toLowerCase()); (n.content || []).forEach(walk); };
  walk(src);
  return [...set];
}

// does the document say anything (text, a table, an image)?
export function docHasContent(src: DocNode): boolean {
  let found = false;
  const walk = (n: DocNode) => { if (found) return; if ((n.type === 'text' && String(n.text || '').trim()) || n.type === 'image' || n.type === 'table' || n.type === 'salaryTable') { found = true; return; } (n.content || []).forEach(walk); };
  walk(src);
  return found;
}

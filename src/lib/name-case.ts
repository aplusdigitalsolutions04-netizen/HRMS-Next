// Names, designations and places are often typed in all capitals or all small letters. In letters and mails they are written
// "Rahul Jangid". A word that already mixes both (McDonald, iOS) is left as it was typed. The saved data is not changed.
const SHORT = new Set(['HR', 'IT', 'QA', 'UI', 'UX', 'CEO', 'CTO', 'CFO', 'COO', 'VP', 'AVP', 'SEO', 'SEM', 'MIS', 'BDE', 'BDM', 'PHP', 'SQL', 'AI', 'ML', 'TL', 'BPO', 'KPO', 'II', 'III', 'IV']);
const SMALL = new Set(['of', 'and', 'the', 'for']);

export function titleCase(value: any): string {
  return String(value ?? '').replace(/[A-Za-z]+/g, (word, at: number, all: string) => {
    if (word !== word.toUpperCase() && word !== word.toLowerCase()) return word;
    const up = word.toUpperCase(), low = word.toLowerCase();
    if (SHORT.has(up)) return up;
    if (at > 0 && SMALL.has(low)) return low;
    if (at > 1 && low === 's' && all[at - 1] === "'") return low;
    return up[0] + low.slice(1);
  });
}

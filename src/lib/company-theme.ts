// The theme colour of a company (Settings > Company Settings). One colour is chosen; the other brand colours of the program are made from it
// (a darker one, a lighter one and the soft backgrounds) and set as the CSS variables of globals.css, so every page that uses them changes.
// The last colour is kept in the browser so the page is drawn in it from the first moment.
const KEY = 'company_theme_color';
const VARS = ['--d-bg', '--d-surface', '--d-surface-2', '--d-surface-3', '--d-line', '--d-ink', '--d-ink-2', '--d-ink-3', '--d-surface-rgb', '--d-bg-rgb', '--bg-secondary', '--border', '--text-main', '--text-muted', '--ink-soft', '--glass', '--bg-primary', '--brand-page', '--brand-tint-rgb', '--brand-glow-rgb', '--ink', '--navy', '--navy-2', '--brand-rgb', '--brand-mid-rgb', '--brand-dark-rgb', '--brand-tint', '--brand-tint-2', '--brand-border', '--brand-muted', '--brand', '--brand-dark', '--brand-mid', '--brand-line', '--brand-soft-2', '--brand-soft'];
export const DEFAULT_THEME = '#6f4e37';
export const THEME_PRESETS: [string, string][] = [['Brown', '#6f4e37'], ['Blue', '#2563eb'], ['Teal', '#0f766e'], ['Green', '#15803d'], ['Purple', '#7c3aed'], ['Rose', '#be123c'], ['Orange', '#c2410c'], ['Slate', '#334155']];

const hex = (h: string) => /^#[0-9a-fA-F]{6}$/.test(h || '') ? h.toLowerCase() : '';
const rgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const toHex = (c: number[]) => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
// mix: t of colour a, (1 - t) of colour b
const mix = (a: string, b: string, t: number) => { const x = rgb(a), y = rgb(b); return toHex([0, 1, 2].map(i => x[i] * t + y[i] * (1 - t))); };

export function paletteFor(base: string, dark: boolean): Record<string, string> {
  const c = hex(base) || DEFAULT_THEME;
  const surface = '#201a17';
  const k = '#0a0a0b';
  const dk: Record<string, string> = dark ? {
    '--d-bg': mix(c, k, 0.07), '--d-surface': mix(c, k, 0.1), '--d-surface-2': mix(c, k, 0.14), '--d-surface-3': mix(c, k, 0.18), '--d-line': mix(c, k, 0.24),
    '--d-ink': mix(c, '#ffffff', 0.08), '--d-ink-2': mix(c, '#ffffff', 0.32), '--d-ink-3': mix(c, '#ffffff', 0.45),
    '--d-surface-rgb': rgb(mix(c, k, 0.1)).join(','), '--d-bg-rgb': rgb(mix(c, k, 0.07)).join(','),
    '--bg-primary': mix(c, k, 0.07), '--bg-secondary': mix(c, k, 0.1), '--border': mix(c, k, 0.24), '--text-main': mix(c, '#ffffff', 0.08), '--text-muted': mix(c, '#ffffff', 0.45), '--ink-soft': mix(c, '#ffffff', 0.32),
    '--glass': `rgba(${rgb(mix(c, k, 0.1)).join(',')},.72)`,
  } : {};
  return {
    ...dk,
    ...(dark ? {} : { '--bg-primary': mix(c, '#ffffff', 0.07) }),
    ...(dark ? {} : { '--brand-page': mix(c, '#ffffff', 0.09), '--ink': mix(c, '#000000', 0.2) }),
    '--brand-tint-rgb': rgb(mix(c, '#ffffff', 0.05)).join(','),
    '--brand-glow-rgb': rgb(mix(c, '#ffffff', 0.55)).join(','),
    '--navy': mix(c, '#000000', 0.2),
    '--navy-2': mix(c, '#000000', 0.3),
    '--brand-rgb': rgb(dark ? mix(c, '#ffffff', 0.72) : c).join(','),
    '--brand-mid-rgb': rgb(mix(c, '#ffffff', 0.82)).join(','),
    '--brand-dark-rgb': rgb(mix(c, '#000000', 0.72)).join(','),
    '--brand-tint': dark ? mix(c, surface, 0.1) : mix(c, '#ffffff', 0.05),
    '--brand-tint-2': dark ? mix(c, surface, 0.16) : mix(c, '#ffffff', 0.11),
    '--brand-border': dark ? mix(c, surface, 0.3) : mix(c, '#ffffff', 0.2),
    '--brand-muted': mix(c, '#ffffff', 0.55),
    '--brand': dark ? mix(c, '#ffffff', 0.72) : c,
    '--brand-dark': dark ? mix(c, '#ffffff', 0.3) : mix(c, '#000000', 0.72),
    '--brand-mid': dark ? mix(c, '#ffffff', 0.5) : mix(c, '#ffffff', 0.82),
    '--brand-line': dark ? mix(c, surface, 0.35) : mix(c, '#ffffff', 0.3),
    '--brand-soft-2': dark ? mix(c, surface, 0.22) : mix(c, '#ffffff', 0.16),
    '--brand-soft': dark ? mix(c, surface, 0.14) : mix(c, '#ffffff', 0.08),
  };
}
const isDark = () => typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark';

export function applyCompanyTheme(color: string | null | undefined, remember = true) {
  if (typeof document === 'undefined') return;
  const c = hex(color || '');
  const st = document.documentElement.style;
  if (!c || c === DEFAULT_THEME) VARS.forEach(v => st.removeProperty(v));
  else { const p = paletteFor(c, isDark()); VARS.forEach(v => (p[v] ? st.setProperty(v, p[v]) : st.removeProperty(v))); }
  (window as any).__companyTheme = c;
  if (remember) { try { if (c && c !== DEFAULT_THEME) localStorage.setItem(KEY, c); else localStorage.removeItem(KEY); } catch { /* ignore */ } }
}
// at start: the remembered colour is applied, and again whenever the light / dark switch changes (the soft backgrounds differ)
export function startCompanyTheme() {
  if (typeof document === 'undefined' || (window as any).__companyThemeOn) return;
  (window as any).__companyThemeOn = true;
  try { if (sessionStorage.getItem('token')) applyCompanyTheme(localStorage.getItem(KEY), false); } catch { /* ignore */ }
  new MutationObserver(() => applyCompanyTheme((window as any).__companyTheme || '', false)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

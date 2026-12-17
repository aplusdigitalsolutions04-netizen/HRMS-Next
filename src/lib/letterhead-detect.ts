// Finds where the empty "body" area of a full-page letterhead is, so the letter text is written between the header and the footer and
// never over them. The page is scaled to A4 (595 x 842 points) and scanned row by row: a row has content when it holds a dark-enough
// pixel. Very pale things (a watermark) and the outer 5% on each side (a coloured edge strip) are ignored.
// Returns the space to keep empty at the top and at the bottom in mm (what the Letterhead page asks for), or null when it cannot be read.
const A4_W = 595, A4_H = 842, PT_MM = 2.8346;

// Pure part: rows -> margins in points. ink[y] is true when row y (0 = top) has content.
export function marginsFromRows(ink: boolean[], height = A4_H): { top: number; bottom: number } | null {
  const GAP = 22; // a blank band at least this tall separates the header / footer from the body
  const first = ink.indexOf(true);
  if (first < 0) return null;
  const last = ink.lastIndexOf(true);
  let headerEnd = first, blank = 0;
  for (let y = first; y <= last; y++) { if (ink[y]) { headerEnd = y; blank = 0; } else { blank++; if (blank >= GAP) break; } }
  let footerStart = last; blank = 0;
  for (let y = last; y >= first; y--) { if (ink[y]) { footerStart = y; blank = 0; } else { blank++; if (blank >= GAP) break; } }
  const hasHeader = headerEnd < height * 0.4, hasFooter = footerStart > height * 0.6;
  return {
    top: Math.round(hasHeader ? Math.min(headerEnd + 16, height * 0.4) : 40),
    bottom: Math.round(hasFooter ? Math.min(height - footerStart + 12, height * 0.35) : 40),
  };
}

export async function detectLetterheadMm(png: Buffer): Promise<{ top_mm: number; bottom_mm: number } | null> {
  try {
    const sharp = (await import('sharp')).default;
    const { data } = await sharp(png).flatten({ background: '#ffffff' }).resize(A4_W, A4_H, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const x0 = Math.floor(A4_W * 0.05), x1 = Math.floor(A4_W * 0.95);
    const ink: boolean[] = new Array(A4_H).fill(false);
    for (let y = 0; y < A4_H; y++) for (let x = x0; x < x1; x++) if (data[y * A4_W + x] < 215) { ink[y] = true; break; }
    const m = marginsFromRows(ink);
    if (!m) return null;
    return { top_mm: Math.min(120, Math.round(m.top / PT_MM)), bottom_mm: Math.min(80, Math.round(m.bottom / PT_MM)) };
  } catch { return null; }
}

// Standalone script (kept outside src/ so Turbopack never bundles it, like pdf-extract.mjs). Draws page 1 of a PDF as a PNG.
// Used when HR uploads the company letterhead as a PDF: the letters are drawn with pdfkit, which can place a picture but not a PDF page.
// usage: node pdf-first-page.mjs <input.pdf> <outDir>   -> writes <outDir>/page.png, and <outDir>/result.json ({ ok } or { ok:false, error })
import fs from 'fs/promises';
import path from 'path';

async function main() {
  const [, , pdfPath, outDir] = process.argv;
  const resultPath = path.join(outDir, 'result.json');
  const buffer = await fs.readFile(pdfPath);
  const { pdf } = await import('pdf-to-img');
  const doc = await pdf(buffer, { scale: 3 });
  for await (const image of doc) {
    await fs.writeFile(path.join(outDir, 'page.png'), image);
    break;
  }
  await fs.writeFile(resultPath, JSON.stringify({ ok: true }));
}
main().catch(async e => {
  const [, , , outDir] = process.argv;
  await fs.writeFile(path.join(outDir, 'result.json'), JSON.stringify({ ok: false, error: e?.message || String(e) })).catch(() => {});
  process.exit(1);
});

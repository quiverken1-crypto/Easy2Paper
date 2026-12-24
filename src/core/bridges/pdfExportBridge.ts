import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { sanitizeFilename } from '../config.js';
import type { AnnotationItem, PaperRecord } from '../types.js';

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = (hex || '#fde047').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 0.99, g: 0.88, b: 0.28 };
  return { r: ((num >> 16) & 255) / 255, g: ((num >> 8) & 255) / 255, b: (num & 255) / 255 };
}

export async function exportAnnotatedPdfCopy(
  paper: PaperRecord,
  originalPdfPath: string,
  annotations: AnnotationItem[],
  exportsDir: string
): Promise<string> {
  const srcBytes = fs.readFileSync(originalPdfPath);
  const pdfDoc = await PDFDocument.load(srcBytes);
  const pages = pdfDoc.getPages();

  for (const ann of annotations) {
    const pageIdx = ann.page - 1;
    if (pageIdx < 0 || pageIdx >= pages.length) continue;
    const page = pages[pageIdx];
    const { width, height } = page.getSize();
    const c = hexToRgb(ann.color);
    const col = rgb(c.r, c.g, c.b);
    const p = ann.payload || {};

    if (ann.kind === 'highlight') {
      const rects = (p.rects as Array<{ x: number; y: number; w: number; h: number }> | undefined) || [];
      for (const r of rects) {
        page.drawRectangle({
          x: r.x * width,
          y: height - (r.y + r.h) * height,
          width: r.w * width,
          height: r.h * height,
          color: col,
          opacity: 0.32,
        });
      }
    } else if (ann.kind === 'ink') {
      const pts = (p.points as Array<{ x: number; y: number }> | undefined) || [];
      for (let i = 1; i < pts.length; i++) {
        page.drawLine({
          start: { x: pts[i - 1].x * width, y: height - pts[i - 1].y * height },
          end: { x: pts[i].x * width, y: height - pts[i].y * height },
          thickness: Number(p.strokeWidth || 2),
          color: col,
          opacity: 0.85,
        });
      }
    } else if (ann.kind === 'note' || ann.kind === 'link') {
      const x = Number(p.x ?? 0.1) * width;
      const y = height - Number(p.y ?? 0.1) * height;
      page.drawCircle({ x, y, size: 7, color: col, opacity: 0.9 });
      const label = String(p.text || p.url || '').slice(0, 80);
      if (label) {
        // Basic ASCII-safe callout note marker; full Unicode notes remain intact in JSON mirror
        const asciiLabel = label.replace(/[^\x20-\x7e]/g, '');
        if (asciiLabel) {
          page.drawText(asciiLabel, {
            x: Math.min(x + 10, width - 160),
            y: Math.max(12, y - 4),
            size: 8,
            color: rgb(0.15, 0.15, 0.15),
          });
        }
      }
    } else if (ann.kind === 'image' && typeof p.dataUrl === 'string') {
      try {
        const b64 = p.dataUrl.replace(/^data:image\/\w+;base64,/, '');
        const bytes = Buffer.from(b64, 'base64');
        const img = p.dataUrl.includes('image/png')
          ? await pdfDoc.embedPng(bytes)
          : await pdfDoc.embedJpg(bytes);
        const w = Number(p.w ?? 0.25) * width;
        const h = Number(p.h ?? 0.15) * height;
        page.drawImage(img, {
          x: Number(p.x ?? 0.1) * width,
          y: height - Number(p.y ?? 0.1) * height - h,
          width: w,
          height: h,
        });
      } catch {
        // skip unsupported embedded images cleanly
      }
    }
  }

  fs.mkdirSync(exportsDir, { recursive: true });
  const outName = `${sanitizeFilename(paper.title, 70)}_annotated.pdf`;
  const outPath = path.join(exportsDir, outName);
  const outBytes = await pdfDoc.save();
  fs.writeFileSync(outPath, outBytes);
  return outPath;
}

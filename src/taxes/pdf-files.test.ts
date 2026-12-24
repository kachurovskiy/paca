import { expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { GERMAN_PDF_PAGE_LIMIT, splitTaxPdf } from './pdf-files';

it('splits at the 200-page boundary and retains every page, orientation and source page number', async () => {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 201; i++) {
    const page = pdf.addPage(i % 2 ? [595.28, 841.89] : [841.89, 595.28]);
    page.drawText(`Evidence page ${i}`, { x: 40, y: 100, font });
  }
  const files = await splitTaxPdf(await pdf.save(), 'example.pdf', GERMAN_PDF_PAGE_LIMIT);
  expect(files.map(file => [file.name, file.pages])).toEqual([['example-part-01-of-02.pdf', 200], ['example-part-02-of-02.pdf', 1]]);
  let number = 0;
  for (const file of files) {
    const task = getDocument({ data: new Uint8Array(file.bytes), useSystemFonts: true });
    try {
      const doc = await task.promise; expect(doc.numPages).toBeLessThanOrEqual(200);
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i), content = await page.getTextContent(); number++;
        const text = content.items.map(item => 'str' in item ? item.str : '').join(' ');
        expect(text).toContain(`Evidence page ${number}`); expect(text).toContain(`Part ${files.indexOf(file) + 1} of 2`);
        expect(page.getViewport({ scale: 1 }).width).toBeCloseTo(number % 2 ? 595.28 : 841.89);
      }
    } finally { await task.destroy(); }
  }
  expect(number).toBe(201);
  pdf.removePage(200);
  const bytes = await pdf.save(), exact = await splitTaxPdf(bytes, 'example.pdf', 200);
  expect(exact).toEqual([{ name: 'example.pdf', bytes, pages: 200 }]);
});

it('honors cancellation and rejects invalid page limits', async () => {
  const abort = new AbortController(); abort.abort();
  await expect(splitTaxPdf(new Uint8Array(), 'example.pdf', 200, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(splitTaxPdf(new Uint8Array(), 'example.pdf', 0)).rejects.toThrow('Invalid PDF page limit');
});

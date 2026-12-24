import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { taxReportPdf } from './pdf';
import { reportFilename, type TaxReport } from './report';

export const GERMAN_PDF_PAGE_LIMIT = 200;
export interface TaxPdfFile { name: string; bytes: Uint8Array; pages: number }

/** Preserve every source page, including its global page number, when a report needs parts. */
export async function splitTaxPdf(bytes: Uint8Array, name: string, limit: number, signal?: AbortSignal): Promise<TaxPdfFile[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Invalid PDF page limit.');
  signal?.throwIfAborted();
  const source = await PDFDocument.load(bytes), count = source.getPageCount();
  signal?.throwIfAborted();
  if (count <= limit) return [{ name, bytes, pages: count }];
  const total = Math.ceil(count / limit), files: TaxPdfFile[] = [];
  for (let start = 0; start < count; start += limit) {
    await new Promise(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted();
    const part = await PDFDocument.create(), end = Math.min(start + limit, count), index = files.length + 1;
    const label = `Part ${index} of ${total} | Report pages ${start + 1}-${end} of ${count}`;
    part.setTitle(`${source.getTitle() ?? name} | Part ${index} of ${total}`);
    part.setAuthor(source.getAuthor() ?? 'paca'); part.setCreator('paca');
    part.setSubject(source.getSubject() ?? 'Tax calculation');
    const created = source.getCreationDate(); if (created) part.setCreationDate(created);
    const modified = source.getModificationDate(); if (modified) part.setModificationDate(modified);
    const font = await part.embedFont(StandardFonts.Helvetica);
    const pages = await part.copyPages(source, Array.from({ length: end - start }, (_, i) => start + i));
    for (const page of pages) {
      part.addPage(page); page.drawText(label, { x: 40, y: 35, size: 7, font, color: rgb(.35, .39, .44) });
    }
    signal?.throwIfAborted();
    files.push({ name: name.replace(/\.pdf$/i, '') + `-part-${String(index).padStart(2, '0')}-of-${String(total).padStart(2, '0')}.pdf`,
      bytes: await part.save(), pages: end - start });
  }
  signal?.throwIfAborted(); return files;
}

export async function taxReportPdfFiles(report: TaxReport, signal?: AbortSignal): Promise<TaxPdfFile[]> {
  const bytes = await taxReportPdf(report, signal), name = reportFilename(report, 'pdf');
  return splitTaxPdf(bytes, name, report.approach === 'germany' ? GERMAN_PDF_PAGE_LIMIT : Number.MAX_SAFE_INTEGER, signal);
}

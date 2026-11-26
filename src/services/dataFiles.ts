// Excel and PDF files for the Admin: export any list, and read a list back in.
// The libraries are loaded only when a file is made or opened.

export type Sheet = { headers: string[]; rows: string[][] };

const isImage = (v: unknown) => typeof v === 'string' && v.startsWith('data:');
/** "memberId" → "Member Id" */
export const headerOf = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
/** "Member Id", "member_id", "MEMBERID" → "memberid" */
export const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Columns of a list: every field, without photos. */
export function columnsOf(rows: Record<string, any>[]): string[] {
  const keys: string[] = [];
  for (const r of rows) for (const [k, v] of Object.entries(r)) if (!keys.includes(k) && !isImage(v)) keys.push(k);
  return keys;
}
const cell = (v: unknown): string | number =>
  v == null || isImage(v) ? '' : typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? JSON.stringify(v) : String(v);
/** Text that a spreadsheet would run as a formula is kept as text. */
const safe = (v: string | number) => typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const stamp = () => new Date().toISOString().slice(0, 10);
const fileName = (title: string, ext: string) => `Diaspora_Connect_${title.replace(/[^A-Za-z0-9]+/g, '_')}_${stamp()}.${ext}`;

export async function exportExcel(title: string, rows: Record<string, any>[]) {
  const { default: ExcelJS } = await import('exceljs');
  const keys = columnsOf(rows);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.addRow(keys.map(headerOf)).font = { bold: true };
  for (const r of rows) ws.addRow(keys.map(k => safe(cell(r[k]))));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.columns.forEach((c, i) => { c.width = Math.min(40, Math.max(10, headerOf(keys[i] || '').length + 2)); });
  save(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName(title, 'xlsx'));
}

export async function exportPdf(title: string, rows: Record<string, any>[]) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const keys = columnsOf(rows);
  const doc = new jsPDF({ orientation: keys.length > 6 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  doc.setFontSize(13);
  doc.text(`Diaspora Connect SACCO: ${title}`, 30, 32);
  doc.setFontSize(8);
  doc.text(`${new Date().toLocaleString('en-GB')} · ${rows.length} records`, 30, 46);
  const small = keys.length > 14 ? 5 : keys.length > 8 ? 6 : 8;
  autoTable(doc, {
    startY: 56, margin: { left: 20, right: 20 },
    head: [keys.map(headerOf)],
    body: rows.map(r => keys.map(k => String(cell(r[k])))),
    styles: { fontSize: small, cellPadding: 2, overflow: 'linebreak' },
    headStyles: { fillColor: [5, 150, 105], fontSize: small },
  });
  save(doc.output('blob'), fileName(title, 'pdf'));
}

// ── reading files ──
function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); out.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out;
}

async function readExcel(file: File): Promise<string[][]> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const out: string[][] = [];
  ws.eachRow({ includeEmpty: false }, r => {
    const vals: string[] = [];
    for (let i = 1; i <= ws.columnCount; i++) {
      const v: any = r.getCell(i).value;
      vals.push(v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10)
        : typeof v === 'object' ? String(v.result ?? v.text ?? (Array.isArray(v.richText) ? v.richText.map((t: any) => t.text).join('') : '')) : String(v));
    }
    out.push(vals);
  });
  return out;
}

/** A table in a PDF: the words on each line, split into columns where the header's columns start. */
async function readPdf(file: File): Promise<string[][]> {
  const pdfjs: any = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const lines: { x: number; s: string }[][] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 200); p++) {
    const page = await pdf.getPage(p);
    const items = (await page.getTextContent()).items.filter((i: any) => i.str?.trim());
    const byY = new Map<number, { x: number; s: string; w: number }[]>();
    for (const i of items as any[]) {
      const y = Math.round(i.transform[5] / 3);
      const key = [...byY.keys()].find(k => Math.abs(k - y) <= 1) ?? y;
      byY.set(key, [...(byY.get(key) || []), { x: i.transform[4], s: i.str.trim(), w: i.width }]);
    }
    for (const y of [...byY.keys()].sort((a, b) => b - a)) {
      // words close together belong to the same cell
      const words = byY.get(y)!.sort((a, b) => a.x - b.x);
      const cells: { x: number; s: string; end: number }[] = [];
      for (const w of words) {
        const last = cells[cells.length - 1];
        if (last && w.x - last.end < 3) { last.s += ' ' + w.s; last.end = w.x + w.w; } else cells.push({ x: w.x, s: w.s, end: w.x + w.w });
      }
      lines.push(cells);
    }
  }
  // the header is the line with the most cells near the top
  const head = lines.slice(0, 15).reduce((a, b) => (b.length > a.length ? b : a), [] as { x: number; s: string }[]);
  if (head.length < 2) return [];
  const starts = head.map(h => h.x);
  const col = (x: number) => { let k = 0; starts.forEach((s, i) => { if (x >= s - 6) k = i; }); return k; };
  const names = head.map(h => h.s);
  let i = lines.indexOf(head) + 1;
  // a header written on two lines
  while (lines[i] && lines[i].every(c => !/\d/.test(c.s) && starts.some(s => Math.abs(s - c.x) < 8))) { for (const c of lines[i]) names[col(c.x)] += ' ' + c.s; i++; }
  const out: string[][] = [names];
  for (const l of lines.slice(i)) {
    if (l.map(c => c.s).join() === head.map(h => h.s).join()) continue; // the header again on the next page
    const r = head.map(() => '');
    for (const c of l) { const k = col(c.x); r[k] = r[k] ? `${r[k]} ${c.s}` : c.s; }
    // text that did not fit on one line continues the row above
    if (!r[0] && out.length > 1) { const prev = out[out.length - 1]; r.forEach((v, k) => { if (v) prev[k] = prev[k] ? `${prev[k]} ${v}` : v; }); continue; }
    if (l.length < 2) continue;
    out.push(r);
  }
  return out;
}

/** The first row is the header. Excel (.xlsx), CSV or PDF. */
export async function readTable(file: File): Promise<Sheet> {
  const name = file.name.toLowerCase();
  if (file.size > 15_000_000) throw new Error('This file is too large.');
  const grid = name.endsWith('.xlsx') ? await readExcel(file)
    : name.endsWith('.csv') ? parseCsv(await file.text())
    : name.endsWith('.pdf') ? await readPdf(file)
    : name.endsWith('.xls') ? (() => { throw new Error('Save this file as .xlsx in Excel first, then import it.'); })()
    : (() => { throw new Error('Choose an Excel, CSV or PDF file.'); })();
  const clean = grid.map(r => r.map(c => String(c ?? '').replace(/^'(?=[=+\-@])/, '').trim())).filter(r => r.some(Boolean));
  if (clean.length < 2) throw new Error('No table was found in this file.');
  return { headers: clean[0], rows: clean.slice(1) };
}

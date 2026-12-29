// Shared ultra-compact OOXML (.xlsx / .docx XML), Excel serial date, and RFC-4180 CSV/TSV engine.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export const MAX_CELL_CHARS = 32_767;
export const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const SS_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const CT_SS = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const CT_PKG = 'application/vnd.openxmlformats-package.';
const BAD_CHK = /[\r\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/;
const BAD_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;
const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export const cleanXmlText = (raw: string, max = 0): string => {
  const s = BAD_CHK.test(raw) ? raw.replace(/\r\n?/g, '\n').replace(BAD_RE, '') : raw;
  return max > 0 && s.length > max ? s.slice(0, max) : s;
};
export const escXml = (raw: string, max = 0): string => {
  const s = cleanXmlText(raw, max);
  return /[&<>"']/.test(s) ? s.replace(/[&<>"']/g, (c) => ESC[c]!) : s;
};
export const decodeXml = (raw: string): string =>
  raw.includes('&') ? raw.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (m, h, d, n) => (h ? String.fromCodePoint(parseInt(h, 16)) : d ? String.fromCodePoint(parseInt(d, 10)) : (ENT[n] ?? m))) : raw;

export function normHex(raw: string | undefined, fb = '0f6cbd'): string {
  const t = (raw ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(t)) return t.toLowerCase();
  if (/^[0-9a-f]{3}$/i.test(t)) { const s = t.toLowerCase(); return s[0]! + s[0]! + s[1]! + s[1]! + s[2]! + s[2]!; }
  return fb;
}

const calcCol = (n: number): string => { let o = ''; do { o = String.fromCharCode(65 + (n % 26)) + o; n = Math.floor(n / 26) - 1; } while (n >= 0); return o; };
const COLS = Array.from({ length: 64 }, (_, i) => calcCol(i));
export const colLetter = (i: number): string => COLS[i] ?? calcCol(i);
export const cellRef = (c: number, r: number): string => `${colLetter(c)}${r}`;

export function colIndex(ref: string): number {
  let idx = 0, i = 0;
  for (; i < ref.length; i++) { const c = ref.charCodeAt(i) & ~32; if (c < 65 || c > 90) break; idx = idx * 26 + (c - 64); }
  return i ? idx - 1 : -1;
}

export function sanitizeSheetName(raw: string, used: Set<string>): string {
  let b = cleanXmlText(raw, MAX_CELL_CHARS).replace(/[\\/?*:[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').trim() || 'Sheet';
  if (b.length > 31) b = b.slice(0, 31).trim().replace(/'+$/g, '') || 'Sheet';
  let cand = b, n = 2;
  while (used.has(cand.toLowerCase())) { const s = ` ${n++}`; cand = `${b.slice(0, 31 - s.length).trim().replace(/'+$/g, '') || 'Sheet'}${s}`; }
  used.add(cand.toLowerCase());
  return cand;
}

export const excelSerialToIso = (s: number): string | null =>
  Number.isFinite(s) && s >= 1 && s <= 2958465 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(s) * 86_400_000).toISOString().slice(0, 10) : null;
export function maybeExcelDate(raw: string): string {
  const s = raw.trim(), n = /^\d{5}(?:\.\d+)?$/.test(s) ? Math.floor(Number(s)) : 0;
  return n >= 20000 && n <= 80000 ? (excelSerialToIso(n) ?? s) : s;
}

export const rootRelsXml = (target: string, withApp = true): string =>
  `${XML_DECL}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="${target}"/><Relationship Id="rId2" Type="${DOC_REL}/metadata/core-properties" Target="docProps/core.xml"/>${withApp ? `<Relationship Id="rId3" Type="${DOC_REL}/extended-properties" Target="docProps/app.xml"/>` : ''}</Relationships>`;
export function corePropsXml(title: string): string {
  const now = new Date().toISOString();
  return `${XML_DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escXml(title)}</dc:title><dc:creator>Hazwright</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
}

export type XlsxCellValue = string | number | null | undefined;
export type XlsxCell = { v: XlsxCellValue; s: number };
export type XlsxSheet = { name: string; rows: XlsxCell[][]; colWidths: number[]; freezeHeader?: boolean; autoFilter?: boolean; merges?: string[]; landscape?: boolean; paper?: 'letter' | 'a4'; selected?: boolean; defaultRowHeight?: number; autoRowHeight?: boolean };

export function computeColWidths(rows: XlsxCell[][], minWidths: number[], maxW = 56): number[] {
  let cols = Math.max(minWidths.length, 1);
  for (const r of rows) if (r.length > cols) cols = r.length;
  const best = Array.from({ length: cols }, (_, c) => minWidths[c] ?? 10);
  for (const row of rows) {
    for (let c = 0; c < row.length; c++) {
      if (best[c]! >= maxW) continue;
      const v = row[c]?.v;
      if (v === null || v === undefined || v === '') continue;
      const t = typeof v === 'number' ? String(v) : cleanXmlText(v, MAX_CELL_CHARS);
      for (let s = 0; s <= t.length; ) { const nl = t.indexOf('\n', s), len = (nl < 0 ? t.length : nl) - s + 3; if (len > best[c]!) best[c] = len > maxW ? maxW : len; if (nl < 0) break; s = nl + 1; }
    }
  }
  return best.map((w) => Math.max(8, Math.min(maxW, Math.round(w))));
}

function rowHeight(row: XlsxCell[], widths: number[]): number | null {
  let maxL = 1;
  for (let c = 0; c < row.length; c++) {
    const v = row[c]?.v;
    if (typeof v !== 'string' || !v) continue;
    const u = Math.max(6, Math.floor(Math.max(8, widths[c] ?? 16) * 1.1)), t = cleanXmlText(v, MAX_CELL_CHARS);
    let lines = 0;
    for (let s = 0; s <= t.length; ) { const nl = t.indexOf('\n', s); lines += Math.max(1, Math.ceil(((nl < 0 ? t.length : nl) - s) / u)); if (nl < 0) break; s = nl + 1; }
    if (lines > maxL) maxL = lines;
  }
  return maxL <= 1 ? null : Math.min(240, maxL * 14 + 6);
}

export function buildXlsx(sheets: XlsxSheet[], stylesXml: string, title: string): Uint8Array {
  const sst: string[] = [], sstMap = new Map<string, number>();
  const intern = (raw: string) => { const t = cleanXmlText(raw, MAX_CELL_CHARS); let id = sstMap.get(t); if (id === undefined) { id = sst.length; sst.push(t); sstMap.set(t, id); } return id; };
  const ov = (p: string, ct: string) => `<Override PartName="${p}" ContentType="${ct}"/>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`${XML_DECL}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="${CT_PKG}relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${ov('/xl/workbook.xml', `${CT_SS}sheet.main+xml`)}${sheets.map((_, i) => ov(`/xl/worksheets/sheet${i + 1}.xml`, `${CT_SS}worksheet+xml`)).join('')}${ov('/xl/styles.xml', `${CT_SS}styles+xml`)}${ov('/xl/sharedStrings.xml', `${CT_SS}sharedStrings+xml`)}${ov('/docProps/core.xml', `${CT_PKG}core-properties+xml`)}${ov('/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml')}</Types>`),
    '_rels/.rels': strToU8(rootRelsXml('xl/workbook.xml', true)),
    'docProps/core.xml': strToU8(corePropsXml(title)),
    'docProps/app.xml': strToU8(`${XML_DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Hazwright</Application><HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>${sheets.length}</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="${sheets.length}" baseType="lpstr">${sheets.map((s) => `<vt:lpstr>${escXml(s.name)}</vt:lpstr>`).join('')}</vt:vector></TitlesOfParts></Properties>`),
    'xl/workbook.xml': strToU8(`${XML_DECL}<workbook xmlns="${SS_NS}" xmlns:r="${DOC_REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`${XML_DECL}<Relationships xmlns="${REL_NS}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${DOC_REL}/styles" Target="styles.xml"/><Relationship Id="rId${sheets.length + 2}" Type="${DOC_REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(stylesXml),
  };
  sheets.forEach((sp, si) => {
    let cols = Math.max(sp.colWidths.length, 1);
    for (const r of sp.rows) if (r.length > cols) cols = r.length;
    const dim = `A1:${cellRef(cols - 1, Math.max(sp.rows.length, 1))}`, autoHt = sp.autoRowHeight !== false;
    const pane = sp.freezeHeader ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : '';
    const out: string[] = [`${XML_DECL}<worksheet xmlns="${SS_NS}"><dimension ref="${dim}"/><sheetViews><sheetView${sp.selected ? ' tabSelected="1"' : ''} workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="${sp.defaultRowHeight ?? 15}"/><cols>${sp.colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>`];
    for (let r = 0; r < sp.rows.length; r++) {
      const row = sp.rows[r]!, rn = r + 1, ht = autoHt ? rowHeight(row, sp.colWidths) : null;
      out.push(ht !== null ? `<row r="${rn}" ht="${ht}" customHeight="1">` : `<row r="${rn}">`);
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (!cell) continue;
        const ref = `${colLetter(c)}${rn}`, v = cell.v;
        out.push(v === null || v === undefined || v === '' ? `<c r="${ref}" s="${cell.s}"/>` : typeof v === 'number' && Number.isFinite(v) ? `<c r="${ref}" s="${cell.s}"><v>${v}</v></c>` : `<c r="${ref}" s="${cell.s}" t="s"><v>${intern(String(v))}</v></c>`);
      }
      out.push('</row>');
    }
    out.push('</sheetData>', sp.autoFilter ? `<autoFilter ref="${dim}"/>` : '', sp.merges?.length ? `<mergeCells count="${sp.merges.length}">${sp.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '', '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>', `<pageSetup paperSize="${sp.paper === 'a4' ? 9 : 1}" orientation="${sp.landscape === false ? 'portrait' : 'landscape'}"/></worksheet>`);
    files[`xl/worksheets/sheet${si + 1}.xml`] = strToU8(out.join(''));
  });
  const sstOut = new Array<string>(sst.length + 2);
  sstOut[0] = `${XML_DECL}<sst xmlns="${SS_NS}" count="${sst.length}" uniqueCount="${sst.length}">`;
  for (let i = 0; i < sst.length; i++) { const t = sst[i]!; sstOut[i + 1] = `<si><t${t.length > 0 && (/^\s|\s$|\n|\t/.test(t) || t.includes('  ')) ? ' xml:space="preserve"' : ''}>${escXml(t)}</t></si>`; }
  sstOut[sst.length + 1] = '</sst>';
  files['xl/sharedStrings.xml'] = strToU8(sstOut.join(''));
  return zipSync(files, { level: 6 });
}

const attr = (a: string, n: string) => { const m = new RegExp(`(?:^|\\s)${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(a); return m ? decodeXml(m[1] ?? m[2] ?? '') : undefined; };
const textRuns = (xml: string) => { let o = '', m: RegExpExecArray | null; const re = /<(?:[a-zA-Z0-9_]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?t>/g; while ((m = re.exec(xml)) !== null) o += decodeXml(m[1] ?? ''); return o; };

export function readXlsxRows(bytes: Uint8Array, sheetMatcher?: (name: string) => boolean): { rowNumber: number; cells: string[] }[] {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(bytes); } catch (e) { throw new Error(`Invalid .xlsx archive: ${e instanceof Error ? e.message : String(e)}`); }
  let path = '';
  if (files['xl/workbook.xml'] && files['xl/_rels/workbook.xml.rels']) {
    const rels = new Map<string, string>();
    let m: RegExpExecArray | null, first = '';
    const relRe = /<Relationship\s+([^>]*?)\/?>/gi, relXml = strFromU8(files['xl/_rels/workbook.xml.rels']!);
    while ((m = relRe.exec(relXml)) !== null) { const id = attr(m[1] ?? '', 'Id'), tg = attr(m[1] ?? '', 'Target'); if (id && tg) rels.set(id, tg); }
    const shRe = /<(?:[a-zA-Z0-9_]+:)?sheet\s+([^>]*?)\/?>/gi, wbXml = strFromU8(files['xl/workbook.xml']!);
    while ((m = shRe.exec(wbXml)) !== null) {
      const a = m[1] ?? '', tg = rels.get(attr(a, 'r:id') ?? attr(a, 'id') ?? '');
      if (!tg) continue;
      const p = tg.startsWith('/') ? tg.slice(1) : tg.startsWith('xl/') ? tg : `xl/${tg}`;
      if (!first && files[p]) first = p;
      if (sheetMatcher?.((attr(a, 'name') ?? '').trim()) && files[p]) { path = p; break; }
    }
    if (!path) path = first;
  }
  if (!path) path = files['xl/worksheets/sheet1.xml'] ? 'xl/worksheets/sheet1.xml' : (Object.keys(files).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0] ?? '');
  if (!path || !files[path]) throw new Error('No worksheet (xl/worksheets/sheet1.xml) found in .xlsx archive.');
  const sst: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    const siRe = /<(?:[a-zA-Z0-9_]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?si>/g, sstXml = strFromU8(files['xl/sharedStrings.xml']!);
    let m: RegExpExecArray | null;
    while ((m = siRe.exec(sstXml)) !== null) sst.push(textRuns(m[1] ?? ''));
  }
  const rows: { rowNumber: number; cells: string[] }[] = [], xml = strFromU8(files[path]!);
  const rowRe = /<(?:[a-zA-Z0-9_]+:)?row(\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?row>/g;
  const cellRe = /<(?:[a-zA-Z0-9_]+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?c>)/g;
  const vRe = /<(?:[a-zA-Z0-9_]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?v>/;
  let rm: RegExpExecArray | null, seq = 0;
  while ((rm = rowRe.exec(xml)) !== null) {
    const pr = Number(attr(rm[1] ?? '', 'r')), rowNumber = Number.isFinite(pr) && pr > 0 ? pr : ++seq;
    seq = rowNumber;
    const cells: string[] = [], body = rm[2] ?? '';
    cellRe.lastIndex = 0;
    let cm: RegExpExecArray | null, nextCol = 0;
    while ((cm = cellRe.exec(body)) !== null) {
      const a = cm[1] ?? '', cb = cm[2] ?? '', ref = attr(a, 'r'), col = ref ? colIndex(ref) : nextCol;
      if (col < 0) continue;
      nextCol = col + 1;
      while (cells.length <= col) cells.push('');
      if (!cb) continue;
      const t = (attr(a, 't') ?? '').toLowerCase();
      if (t === 'inlinestr') cells[col] = textRuns(cb);
      else { const vm = vRe.exec(cb), raw = vm ? decodeXml(vm[1] ?? '') : '', idx = t === 's' ? Number(raw) : -1; cells[col] = t === 's' ? (Number.isInteger(idx) && idx >= 0 && idx < sst.length ? sst[idx]! : '') : t === 'b' ? (raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw) : raw; }
    }
    rows.push({ rowNumber, cells });
  }
  return rows;
}

export type CsvParseOptions = { delimiter?: '\t' | ',' | ';'; allowSemicolon?: boolean; maxRows?: number; maxCells?: number; trimCells?: boolean; skipEmptyRows?: boolean; trimTrailingEmptyRows?: boolean };
export function detectCsvDelim(text: string, allowSemi = false): '\t' | ',' | ';' {
  const s = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (allowSemi) {
    const nl = s.search(/\r|\n/), line = nl < 0 ? s : s.slice(0, nl);
    let t = 0, c = 0, sc = 0;
    for (let i = 0; i < line.length; i++) if (line[i] === '\t') t++; else if (line[i] === ',') c++; else if (line[i] === ';') sc++;
    return t >= c && t >= sc && t > 0 ? '\t' : sc > c && sc > 0 ? ';' : ',';
  }
  let inQ = false, t = 0, c = 0;
  for (let i = 0, lim = Math.min(s.length, 16384); i < lim; i++) {
    if (s[i] === '"') { if (inQ && s[i + 1] === '"') i++; else inQ = !inQ; } else if (!inQ) { if (s[i] === '\t') t++; else if (s[i] === ',') c++; }
  }
  return t > 0 ? '\t' : c > 0 ? ',' : '\t';
}

export function parseCsvGrid(text: string, opts: CsvParseOptions = {}) {
  const s = text.startsWith('\uFEFF') ? text.slice(1) : text, delimiter = opts.delimiter ?? detectCsvDelim(s, opts.allowSemicolon);
  const maxR = opts.maxRows ?? Infinity, maxC = opts.maxCells ?? Infinity, trim = opts.trimCells ?? false, skip = opts.skipEmptyRows ?? false, trimEnd = opts.trimTrailingEmptyRows ?? !skip;
  if (!s.length || (skip && !s.trim())) return { rows: [] as string[][], delimiter, truncated: false, totalRowsSeen: 0 };
  const rows: string[][] = [];
  let row: string[] = [], field = '', inQ = false, afterQ = false, cells = 0, truncated = false, i = 0;
  const pushCell = () => (cells + 1 > maxC ? !(truncated = true) : (row.push(trim ? field.trim() : field), (field = ''), (afterQ = false), cells++, true));
  const pushRow = () => { if (!skip || row.some((c) => c !== '')) rows.push(row); row = []; };
  while (i < s.length) {
    const ch = s[i]!;
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; } else { inQ = false; afterQ = true; i++; } }
      else if (ch === '\r') { field += '\n'; i += s[i + 1] === '\n' ? 2 : 1; } else { field += ch; i++; }
    } else if (ch === '"' && !afterQ && (!field.length || (trim && !field.trim()))) { field = ''; inQ = true; i++; }
    else if (ch === delimiter) { if (!pushCell()) break; i++; }
    else if (ch === '\r' || ch === '\n') {
      const next = ch === '\r' && s[i + 1] === '\n' ? i + 2 : i + 1;
      if (!pushCell()) break;
      if (rows.length + 1 > maxR) { truncated = true; break; }
      pushRow();
      if (rows.length === maxR) { if (/\S/.test(s.slice(next))) truncated = true; break; }
      i = next;
    } else { field += ch; i++; }
  }
  if (!truncated && (field.length > 0 || row.length > 0 || afterQ)) { if (cells + 1 <= maxC && rows.length + 1 <= maxR) { row.push(trim ? field.trim() : field); pushRow(); } else truncated = true; }
  const totalRowsSeen = rows.length;
  if (trimEnd) while (rows.length > 0 && rows[rows.length - 1]!.every((c) => !c.trim())) rows.pop();
  return { rows, delimiter, truncated, totalRowsSeen };
}

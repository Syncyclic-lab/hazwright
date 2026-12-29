// Pure offline OOXML (.xlsx) workbook generator. Produces a valid Excel 2007+
// workbook readable by Excel, LibreOffice Calc, and calamine, using only fflate.
import { strToU8, zipSync } from 'fflate';
import { ownText, setupOf as hazopOf, stageOf } from './hazop';
import {
  asChance,
  causeOf,
  frequencyWords,
  KEY,
  layerInput,
  notCounted,
  rowsOf,
  scientific,
  setupOf as lopaOf,
  shortAnswer,
  silFor,
  sumOf,
  summarize,
  times,
  type LopaSetup,
} from './lopa';
import { linkedItems, type Entries, type Entry, type ItemKind } from './model';
import { read, reportColumns } from './report-content';
import { rankAt, ratingOf, textOn, type Matrix, type RiskLevel } from './risk';

const MAX_SHEET_NAME = 31;
const MAX_CELL_CHARS = 32_767;
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

// XML 1.0 forbids C0 controls except TAB (0x09), LF (0x0A), and CR (0x0D), plus FFFE/FFFF.
const ILLEGAL_XML_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;
const INVALID_SHEET_CHARS_RE = /[\\/?*:[\]]/g;

function cleanText(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, '\n').replace(ILLEGAL_XML_RE, '');
  return normalized.length > MAX_CELL_CHARS ? normalized.slice(0, MAX_CELL_CHARS) : normalized;
}

function escapeXml(raw: string): string {
  return cleanText(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeHex(raw: string | undefined, fallback = '0f6cbd'): string {
  const trimmed = (raw ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^[0-9a-f]{3}$/i.test(trimmed)) {
    return trimmed
      .toLowerCase()
      .split('')
      .map((c) => c + c)
      .join('');
  }
  return fallback;
}

function argb(hex6: string): string {
  return `FF${hex6.toUpperCase()}`;
}

export function sanitizeSheetName(raw: string, used: Set<string>): string {
  let base = cleanText(raw).replace(INVALID_SHEET_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  base = base.replace(/^'+|'+$/g, '').trim();
  if (!base) base = 'Sheet';
  if (base.length > MAX_SHEET_NAME) base = base.slice(0, MAX_SHEET_NAME).trim().replace(/'+$/g, '') || 'Sheet';

  let candidate = base;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` ${counter++}`;
    const trimmedBase = base.slice(0, MAX_SHEET_NAME - suffix.length).trim().replace(/'+$/g, '') || 'Sheet';
    candidate = `${trimmedBase}${suffix}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function colLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function cellRef(col: number, row: number): string {
  return `${colLetter(col)}${row}`;
}

class SharedStrings {
  private readonly list: string[] = [];
  private readonly map = new Map<string, number>();

  intern(raw: string): number {
    const text = cleanText(raw);
    const existing = this.map.get(text);
    if (existing !== undefined) return existing;
    const id = this.list.length;
    this.list.push(text);
    this.map.set(text, id);
    return id;
  }

  toXml(): string {
    const items = this.list.map((text) => {
      const needsPreserve = text.length > 0 && (/^\s|\s$|\n|\t/.test(text) || text.includes('  '));
      const attr = needsPreserve ? ' xml:space="preserve"' : '';
      return `<si><t${attr}>${escapeXml(text)}</t></si>`;
    });
    return (
      `${XML_DECLARATION}` +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${this.list.length}" uniqueCount="${this.list.length}">` +
      items.join('') +
      `</sst>`
    );
  }
}

class StyleSheet {
  private readonly fonts: string[] = [];
  private readonly fills: string[] = [];
  private readonly borders: string[] = [];
  private readonly cellXfs: string[] = [];
  private readonly riskStyles = new Map<string, number>();

  // Fixed style indices
  readonly plain = 0;
  readonly text = 1;
  readonly header = 2;
  readonly label = 3;
  readonly title = 4;
  readonly section = 5;
  readonly muted = 6;
  readonly integer = 7;
  readonly zebraText = 8;
  readonly zebraInt = 9;
  readonly scientific = 10;
  readonly met = 11;
  readonly short = 12;

  constructor(accentHex: string) {
    const accent = normalizeHex(accentHex, '0f6cbd');
    const accentInk = textOn(`#${accent}`).slice(1);

    // Fonts
    // 0: normal
    this.fonts.push(fontXml(10, '18212d', false));
    // 1: header (on accent)
    this.fonts.push(fontXml(10, accentInk, true));
    // 2: bold dark
    this.fonts.push(fontXml(10, '18212d', true));
    // 3: title
    this.fonts.push(fontXml(14, accent, true));
    // 4: muted
    this.fonts.push(fontXml(10, '5b6678', false));
    // 5: met green bold
    this.fonts.push(fontXml(10, '166534', true));
    // 6: short red bold
    this.fonts.push(fontXml(10, '991b1b', true));

    // Fills — OOXML requires index 0 = none and index 1 = gray125.
    this.fills.push('<fill><patternFill patternType="none"/></fill>');
    this.fills.push('<fill><patternFill patternType="gray125"/></fill>');
    // 2: header accent fill
    this.fills.push(fillXml(accent));
    // 3: band / label fill
    this.fills.push(fillXml('eef2f7'));
    // 4: zebra fill
    this.fills.push(fillXml('f8fafc'));
    // 5: met fill
    this.fills.push(fillXml('dcfce7'));
    // 6: short fill
    this.fills.push(fillXml('fee2e2'));

    // Borders
    this.borders.push('<border><left/><right/><top/><bottom/><diagonal/></border>');
    this.borders.push(
      '<border>' +
        '<left style="thin"><color rgb="FFC9D3DF"/></left>' +
        '<right style="thin"><color rgb="FFC9D3DF"/></right>' +
        '<top style="thin"><color rgb="FFC9D3DF"/></top>' +
        '<bottom style="thin"><color rgb="FFC9D3DF"/></bottom>' +
        '<diagonal/>' +
        '</border>',
    );

    // cellXfs — indices match the readonly fields above.
    this.cellXfs.push(xfXml(0, 0, 0, 0, 'left', 'top', false)); // 0 plain
    this.cellXfs.push(xfXml(0, 0, 0, 1, 'left', 'top', true)); // 1 text
    this.cellXfs.push(xfXml(0, 1, 2, 1, 'left', 'center', true)); // 2 header
    this.cellXfs.push(xfXml(0, 2, 3, 1, 'left', 'top', true)); // 3 label
    this.cellXfs.push(xfXml(0, 3, 0, 0, 'left', 'center', false)); // 4 title
    this.cellXfs.push(xfXml(0, 2, 3, 1, 'left', 'center', true)); // 5 section
    this.cellXfs.push(xfXml(0, 4, 0, 1, 'left', 'top', true)); // 6 muted
    this.cellXfs.push(xfXml(1, 0, 0, 1, 'right', 'top', false)); // 7 integer (numFmtId 1 = 0)
    this.cellXfs.push(xfXml(0, 0, 4, 1, 'left', 'top', true)); // 8 zebraText
    this.cellXfs.push(xfXml(1, 0, 4, 1, 'right', 'top', false)); // 9 zebraInt
    this.cellXfs.push(xfXml(11, 0, 0, 1, 'right', 'top', false)); // 10 scientific (numFmtId 11 = 0.00E+00)
    this.cellXfs.push(xfXml(0, 5, 5, 1, 'left', 'top', true)); // 11 met
    this.cellXfs.push(xfXml(0, 6, 6, 1, 'left', 'top', true)); // 12 short
  }

  riskStyle(rawColor: string): number {
    const hex = normalizeHex(rawColor, 'fed7aa');
    const cached = this.riskStyles.get(hex);
    if (cached !== undefined) return cached;

    const ink = textOn(`#${hex}`).slice(1);
    const fontId = this.fonts.length;
    this.fonts.push(fontXml(10, ink, true));
    const fillId = this.fills.length;
    this.fills.push(fillXml(hex));
    const styleId = this.cellXfs.length;
    this.cellXfs.push(xfXml(0, fontId, fillId, 1, 'left', 'center', true));
    this.riskStyles.set(hex, styleId);
    return styleId;
  }

  toXml(): string {
    return (
      `${XML_DECLARATION}` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>` +
      `<fills count="${this.fills.length}">${this.fills.join('')}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join('')}</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="${this.cellXfs.length}">${this.cellXfs.join('')}</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `<dxfs count="0"/>` +
      `<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>` +
      `</styleSheet>`
    );
  }
}

function fontXml(sizePt: number, colorHex: string, bold: boolean): string {
  return (
    `<font>` +
    (bold ? '<b/>' : '') +
    `<sz val="${sizePt}"/>` +
    `<color rgb="${argb(colorHex)}"/>` +
    `<name val="Calibri"/>` +
    `<family val="2"/>` +
    `</font>`
  );
}

function fillXml(colorHex: string): string {
  return `<fill><patternFill patternType="solid"><fgColor rgb="${argb(colorHex)}"/><bgColor indexed="64"/></patternFill></fill>`;
}

function xfXml(
  numFmtId: number,
  fontId: number,
  fillId: number,
  borderId: number,
  horizontal: 'left' | 'right' | 'center',
  vertical: 'top' | 'center',
  wrapText: boolean,
): string {
  return (
    `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"` +
    ` applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"${numFmtId ? ' applyNumberFormat="1"' : ''}>` +
    `<alignment horizontal="${horizontal}" vertical="${vertical}"${wrapText ? ' wrapText="1"' : ''}/>` +
    `</xf>`
  );
}

type CellValue = string | number | null | undefined;
type SheetCell = { v: CellValue; s: number };
type SheetSpec = {
  name: string;
  rows: SheetCell[][];
  colWidths: number[];
  freezeHeader?: boolean;
  autoFilter?: boolean;
  merges?: string[];
  landscape?: boolean;
  paper?: 'letter' | 'a4';
  selected?: boolean;
};

function estimateRowHeight(row: SheetCell[], colWidths: number[]): number | null {
  let maxLines = 1;
  for (let c = 0; c < row.length; c++) {
    const val = row[c]?.v;
    if (typeof val !== 'string' || !val) continue;
    const width = Math.max(8, colWidths[c] ?? 16);
    const usable = Math.max(6, Math.floor(width * 1.1));
    let lines = 0;
    for (const part of cleanText(val).split('\n')) {
      lines += Math.max(1, Math.ceil(part.length / usable));
    }
    if (lines > maxLines) maxLines = lines;
  }
  if (maxLines <= 1) return null;
  return Math.min(240, maxLines * 14 + 6);
}

function computeColWidths(rows: SheetCell[][], minWidths: number[], maxWidth = 56): number[] {
  const cols = Math.max(minWidths.length, ...rows.map((r) => r.length), 1);
  const widths: number[] = [];
  for (let c = 0; c < cols; c++) {
    let best = minWidths[c] ?? 10;
    for (const row of rows) {
      const val = row[c]?.v;
      if (val === null || val === undefined || val === '') continue;
      const text = typeof val === 'number' ? String(val) : cleanText(val);
      for (const line of text.split('\n')) {
        best = Math.max(best, Math.min(maxWidth, line.length + 3));
      }
    }
    widths.push(Math.max(8, Math.min(maxWidth, Math.round(best))));
  }
  return widths;
}

function buildWorksheetXml(spec: SheetSpec, strings: SharedStrings): string {
  const colCount = Math.max(spec.colWidths.length, ...spec.rows.map((r) => r.length), 1);
  const rowCount = Math.max(spec.rows.length, 1);
  const dimensionRef = `A1:${cellRef(colCount - 1, rowCount)}`;

  const paneXml = spec.freezeHeader
    ? `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>` +
      `<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>`
    : '';
  const tabSelected = spec.selected ? ' tabSelected="1"' : '';
  const sheetViewsXml = `<sheetViews><sheetView${tabSelected} workbookViewId="0">${paneXml}</sheetView></sheetViews>`;

  const colsXml =
    `<cols>` +
    spec.colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
      .join('') +
    `</cols>`;

  const rowsXml: string[] = [];
  for (let r = 0; r < spec.rows.length; r++) {
    const row = spec.rows[r]!;
    const rowNum = r + 1;
    const height = estimateRowHeight(row, spec.colWidths);
    const heightAttr = height !== null ? ` ht="${height}" customHeight="1"` : '';
    const cellsXml: string[] = [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (!cell) continue;
      const ref = cellRef(c, rowNum);
      const v = cell.v;
      if (v === null || v === undefined || v === '') {
        cellsXml.push(`<c r="${ref}" s="${cell.s}"/>`);
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        cellsXml.push(`<c r="${ref}" s="${cell.s}"><v>${v}</v></c>`);
      } else {
        const sid = strings.intern(String(v));
        cellsXml.push(`<c r="${ref}" s="${cell.s}" t="s"><v>${sid}</v></c>`);
      }
    }
    rowsXml.push(`<row r="${rowNum}"${heightAttr}>${cellsXml.join('')}</row>`);
  }

  const autoFilterXml = spec.autoFilter ? `<autoFilter ref="A1:${cellRef(colCount - 1, rowCount)}"/>` : '';
  const mergesXml =
    spec.merges && spec.merges.length
      ? `<mergeCells count="${spec.merges.length}">${spec.merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
      : '';
  const paperSize = spec.paper === 'a4' ? 9 : 1;
  const orientation = spec.landscape === false ? 'portrait' : 'landscape';

  return (
    `${XML_DECLARATION}` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="${dimensionRef}"/>` +
    sheetViewsXml +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    colsXml +
    `<sheetData>${rowsXml.join('')}</sheetData>` +
    autoFilterXml +
    mergesXml +
    `<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>` +
    `<pageSetup paperSize="${paperSize}" orientation="${orientation}"/>` +
    `</worksheet>`
  );
}

function formatRiskCell(matrix: Matrix, cause: Entry, stageId: string, styles: StyleSheet, fallbackStyle: number): SheetCell {
  const rating = ratingOf(matrix, cause, stageId);
  const { worst, likelihood } = rating;
  if (!worst || !likelihood) {
    return { v: '', s: fallbackStyle };
  }
  if (matrix.categories.length < 2) {
    return { v: `${worst.severity.code}${likelihood.code} ${worst.risk.name}`, s: styles.riskStyle(worst.risk.color) };
  }
  const lines = matrix.categories.flatMap((category) => {
    const severity = rating.severities[category.id];
    const rank = severity && rankAt(matrix, likelihood.id, severity.id);
    return rank ? [`${category.name}: ${severity.code}${likelihood.code} ${rank.name}`] : [];
  });
  return { v: lines.join('\n'), s: styles.riskStyle(worst.risk.color) };
}

function worstRiskForCauses(matrix: Matrix, entries: Entries, causes: string[], stageId: string): RiskLevel | undefined {
  if (!stageId) return undefined;
  const ranks = causes.flatMap((id) => {
    const cause = entries.get(id);
    return cause ? (ratingOf(matrix, cause, stageId).worst?.risk ?? []) : [];
  });
  return ranks.sort((a, b) => matrix.risks.indexOf(b) - matrix.risks.indexOf(a))[0];
}

function formatLopaNumber(value: number | null, setup: LopaSetup): CellValue {
  if (value === null || !Number.isFinite(value)) return '';
  return setup.numbers === 'factor' ? frequencyWords(value, 'factor') : value;
}

function formatCredit(pfd: number, setup: LopaSetup): string {
  return setup.numbers === 'factor' ? `RRF ${times(1 / pfd)}` : `PFD ${scientific(pfd)}`;
}

function buildCauseNodeMap(study: ReturnType<typeof read>): Map<string, { node: Entry; number: number; deviation: Entry; devNum: number }> {
  const map = new Map<string, { node: Entry; number: number; deviation: Entry; devNum: number }>();
  for (const { node, number } of study.nodes) {
    study.index.childrenOf(node.id).forEach((deviation, d) => {
      study.index.childrenOf(deviation.id).forEach((cause) => {
        map.set(cause.id, { node, number, deviation, devNum: d + 1 });
      });
    });
  }
  return map;
}

function buildLopaByCause(entries: Entries, index: ReturnType<typeof read>['index']) {
  const byCause = new Map<string, string[]>();
  summarize(entries, index).forEach(({ sheet, verdict }, i) => {
    const from = sheet.values[KEY.from] ?? '';
    if (!from) return;
    const note = `LOPA ${i + 1}: ${shortAnswer(verdict)}`;
    byCause.set(from, [...(byCause.get(from) ?? []), note]);
  });
  return byCause;
}

function buildSummarySheet(
  name: string,
  study: ReturnType<typeof read>,
  entries: Entries,
  styles: StyleSheet,
): SheetSpec {
  const { index, matrix, nodes, refs, items, words, report } = study;
  const deviations = nodes.flatMap(({ node }) => index.childrenOf(node.id));
  const causes = [...refs.keys()].map((id) => entries.get(id)!).filter(Boolean);
  const countItems = (letter: string) => [...items.values()].filter((i) => i.ref.startsWith(letter)).length;
  const sheets = summarize(entries, index);
  const stageCols = Math.max(2, matrix.stages.length + 1);
  const lastCol = Math.max(1, stageCols - 1);

  const rows: SheetCell[][] = [];
  const merges: string[] = [];

  // Title banner
  rows.push([{ v: words.title || 'HAZOP / LOPA Study', s: styles.title }]);
  merges.push(`A1:${cellRef(lastCol, 1)}`);
  if (words.subtitle) {
    rows.push([{ v: words.subtitle, s: styles.muted }]);
    merges.push(`A2:${cellRef(lastCol, 2)}`);
  }
  rows.push([]);

  // Study details
  const detailRows: [string, string][] = (
    [
      ['Client', words.client ?? ''],
      ['Site or unit', words.site ?? ''],
      ['Project number', words.project ?? ''],
      ['Revision', words.revision ?? ''],
      ['Date', words.date ?? ''],
      ['Facilitator', words.facilitator ?? ''],
      ['Scribe', words.scribe ?? ''],
      ['Team', words.team ?? ''],
    ] as [string, string][]
  ).filter(([, value]) => value.length > 0);

  if (detailRows.length) {
    rows.push([
      { v: 'Study details', s: styles.header },
      { v: 'Value', s: styles.header },
    ]);
    for (const [label, value] of detailRows) {
      rows.push([
        { v: label, s: styles.label },
        { v: value, s: styles.text },
      ]);
    }
    rows.push([]);
  }

  // Counts
  rows.push([
    { v: 'In this study', s: styles.header },
    { v: 'Count', s: styles.header },
  ]);
  const counts: [string, number][] = [
    ['Nodes', nodes.length],
    ['Deviations', deviations.length],
    ['Causes', causes.length],
    ['Safeguards', countItems('S')],
    ['Recommendations', countItems('R')],
    ['LOPA sheets', sheets.length],
  ];
  if (sheets.length) {
    counts.push(['LOPA sheets meeting target', sheets.filter((s) => s.verdict.state === 'met').length]);
    counts.push(['LOPA sheets with gap', sheets.filter((s) => s.verdict.state === 'short').length]);
    counts.push(['LOPA sheets incomplete', sheets.filter((s) => s.verdict.state === 'incomplete').length]);
  }
  for (const [label, count] of counts) {
    rows.push([
      { v: label, s: styles.label },
      { v: count, s: styles.integer },
    ]);
  }
  rows.push([]);

  // Causes by risk rank matrix
  if (matrix.stages.length) {
    rows.push([
      { v: 'Causes by risk rank', s: styles.header },
      ...matrix.stages.map((s) => ({ v: s.name, s: styles.header })),
    ]);
    const stageIds = matrix.stages.map((stage) => causes.map((cause) => ratingOf(matrix, cause, stage.id).worst?.risk.id));
    for (const risk of [...matrix.risks].reverse()) {
      rows.push([
        { v: risk.name, s: styles.riskStyle(risk.color) },
        ...stageIds.map((list) => ({ v: list.filter((id) => id === risk.id).length, s: styles.integer })),
      ]);
    }
    rows.push([
      { v: 'Not rated', s: styles.label },
      ...stageIds.map((list) => ({ v: list.filter((id) => !id).length, s: styles.integer })),
    ]);
  }

  return {
    name,
    rows,
    colWidths: computeColWidths(rows, [28, 22, ...matrix.stages.slice(1).map(() => 18)], 56),
    merges,
    landscape: report.landscape,
    paper: report.paper,
    selected: true,
  };
}

function buildActionRegisterSheet(
  name: string,
  study: ReturnType<typeof read>,
  entries: Entries,
  styles: StyleSheet,
): SheetSpec {
  const { index, matrix, refs, items, report } = study;
  const nodeFields = hazopOf(entries).nodeFields.filter((f) => !f.hidden);
  const causeNodeMap = buildCauseNodeMap(study);
  const lopaByCause = buildLopaByCause(entries, index);
  const recs = [...items.values()].filter((i) => i.ref.startsWith('R'));

  const extraKeys = [
    ...new Set(
      recs.flatMap(({ item }) =>
        Object.keys(item.values).filter((k) => !k.startsWith('risk.') && !k.startsWith('lopa.')),
      ),
    ),
  ].sort();
  const columnNames = new Map(hazopOf(entries).columns.map((c) => [`col.${c.id}`, c.name]));
  const extraHeader = (key: string) => columnNames.get(key) ?? (key.startsWith('col.') ? key.slice(4) : key);
  const hasNotes = recs.some(({ item }) => item.detail.trim().length > 0);

  const stageHeaders = matrix.stages.length
    ? matrix.stages.map((s) => `Worst ${s.name}`)
    : ['Worst Before Risk', 'Worst After Risk'];

  const headers = [
    'Ref',
    'Recommendation',
    'Linked Cause Refs',
    'Cause Count',
    'Nodes',
    ...nodeFields.map((f) => f.name),
    ...stageHeaders,
    'LOPA Gap Status',
    ...(hasNotes ? ['Notes'] : []),
    ...extraKeys.map(extraHeader),
  ];

  const rows: SheetCell[][] = [headers.map((h) => ({ v: h, s: styles.header }))];

  recs.forEach(({ ref, item, causes }, idx) => {
    const baseText = idx % 2 === 1 ? styles.zebraText : styles.text;
    const baseInt = idx % 2 === 1 ? styles.zebraInt : styles.integer;
    const causeRefs = causes.map((id) => refs.get(id) ?? '').filter(Boolean);
    const linkedNodes: Entry[] = [];
    const seenNodes = new Set<string>();
    for (const cid of causes) {
      const info = causeNodeMap.get(cid);
      if (info && !seenNodes.has(info.node.id)) {
        seenNodes.add(info.node.id);
        linkedNodes.push(info.node);
      }
    }
    const nodeNames = linkedNodes.map((n) => n.text).filter(Boolean).join('; ');
    const nodeFieldCells = nodeFields.map((field) => {
      const vals = [...new Set(linkedNodes.map((n) => ownText(field, n)).filter(Boolean))];
      return { v: vals.join('; '), s: baseText };
    });

    const stageCells: SheetCell[] = matrix.stages.length
      ? matrix.stages.map((stage) => {
          const worst = worstRiskForCauses(matrix, entries, causes, stage.id);
          return worst ? { v: worst.name, s: styles.riskStyle(worst.color) } : { v: '', s: baseText };
        })
      : [
          { v: '', s: baseText },
          { v: '', s: baseText },
        ];

    const lopaNotes = [...new Set(causes.flatMap((cid) => lopaByCause.get(cid) ?? []))];
    const hasShort = lopaNotes.some((n) => n.includes('Short by'));
    const allMet = lopaNotes.length > 0 && lopaNotes.every((n) => n.includes('Meets target'));
    const lopaStyle = hasShort ? styles.short : allMet ? styles.met : baseText;

    rows.push([
      { v: ref, s: idx % 2 === 1 ? styles.zebraText : styles.label },
      { v: item.text, s: baseText },
      { v: causeRefs.join(', '), s: baseText },
      { v: causes.length, s: baseInt },
      { v: nodeNames, s: baseText },
      ...nodeFieldCells,
      ...stageCells,
      { v: lopaNotes.join('\n'), s: lopaStyle },
      ...(hasNotes ? [{ v: item.detail, s: baseText }] : []),
      ...extraKeys.map((k) => ({ v: item.values[k] ?? '', s: baseText })),
    ]);
  });

  const minWidths = [
    8,
    40,
    18,
    12,
    22,
    ...nodeFields.map(() => 14),
    ...stageHeaders.map(() => 16),
    22,
    ...(hasNotes ? [28] : []),
    ...extraKeys.map(() => 14),
  ];

  return {
    name,
    rows,
    colWidths: computeColWidths(rows, minWidths, 60),
    freezeHeader: true,
    autoFilter: true,
    landscape: report.landscape,
    paper: report.paper,
  };
}

function buildHazopSheet(
  name: string,
  study: ReturnType<typeof read>,
  entries: Entries,
  styles: StyleSheet,
): SheetSpec {
  const { index, matrix, nodes, refs, items, report } = study;
  const columns = reportColumns(entries).filter((c) => !report.leftOutColumns.includes(c.id));
  const nodeFields = hazopOf(entries).nodeFields.filter((f) => !f.hidden);
  const lopaByCause = buildLopaByCause(entries, index);

  const headers = [
    'Node',
    ...nodeFields.map((f) => f.name),
    'Deviation',
    'Cause Ref',
    ...columns.map((c) => c.name),
    'LOPA Notes',
  ];
  const rows: SheetCell[][] = [headers.map((h) => ({ v: h, s: styles.header }))];

  const itemLines = (cause: Entry, kind: ItemKind): string =>
    linkedItems(entries, index, cause.id, kind)
      .map(({ item }) => `${items.get(item.id)?.ref ?? ''}  ${item.text}`.trim())
      .join('\n');

  let dataRowIdx = 0;
  for (const { node, number } of nodes) {
    const nodeLabel = `${number}. ${node.text}`;
    const nodeFieldVals = nodeFields.map((f) => ownText(f, node));
    index.childrenOf(node.id).forEach((deviation, d) => {
      const devLabel = `${number}.${d + 1} ${deviation.text}`;
      const causes = index.childrenOf(deviation.id);
      if (!causes.length) {
        if (!report.emptyDeviations) return;
        const base = dataRowIdx++ % 2 === 1 ? styles.zebraText : styles.muted;
        rows.push([
          { v: nodeLabel, s: base },
          ...nodeFieldVals.map((v) => ({ v, s: base })),
          { v: devLabel, s: base },
          { v: '', s: base },
          ...columns.map((col) => ({
            v: col.id === 'cause' ? '(no causes recorded)' : '',
            s: base,
          })),
          { v: '', s: base },
        ]);
        return;
      }
      for (const cause of causes) {
        const base = dataRowIdx++ % 2 === 1 ? styles.zebraText : styles.text;
        const ref = refs.get(cause.id) ?? '';
        const colCells: SheetCell[] = columns.map((col) => {
          if (col.type === 'risk') return formatRiskCell(matrix, cause, stageOf(col), styles, base);
          if (col.id === 'cause') return { v: cause.text, s: base };
          if (col.id === 'consequence') return { v: cause.detail, s: base };
          if (col.id === 'safeguards') return { v: itemLines(cause, 'safeguard'), s: base };
          if (col.id === 'recommendations') return { v: itemLines(cause, 'recommendation'), s: base };
          return { v: ownText(col, cause), s: base };
        });
        const lopaNotes = (lopaByCause.get(cause.id) ?? []).join('\n');
        const lopaStyle = lopaNotes.includes('Short by')
          ? styles.short
          : lopaNotes.includes('Meets target')
            ? styles.met
            : base;
        rows.push([
          { v: nodeLabel, s: base },
          ...nodeFieldVals.map((v) => ({ v, s: base })),
          { v: devLabel, s: base },
          { v: ref, s: base },
          ...colCells,
          { v: lopaNotes, s: lopaStyle },
        ]);
      }
    });
  }

  const minWidths = [
    20,
    ...nodeFields.map(() => 14),
    20,
    10,
    ...columns.map((c) => (c.width === 'wide' ? 32 : c.width === 'narrow' ? 14 : 24)),
    22,
  ];

  return {
    name,
    rows,
    colWidths: computeColWidths(rows, minWidths, 56),
    freezeHeader: true,
    autoFilter: true,
    landscape: report.landscape,
    paper: report.paper,
  };
}

function buildLopaSheet(
  name: string,
  study: ReturnType<typeof read>,
  entries: Entries,
  styles: StyleSheet,
): SheetSpec {
  const { index, matrix, refs, report } = study;
  const setup = lopaOf(entries);
  const factor = setup.numbers === 'factor';
  const extraCols = setup.columns.filter((c) => !c.hidden);
  const sheets = summarize(entries, index);

  const unit = factor ? ' (1 in N yr)' : ' (/yr)';
  const headers = [
    'Sheet #',
    'Title',
    'Linked Cause Ref',
    'Consequence',
    'Severity',
    'Initiating Event',
    `Frequency${unit}`,
    `Target${unit}`,
    'Counted Layers',
    'Modifiers',
    `Mitigated Frequency${unit}`,
    'Verdict / Gap',
    'SIL Band',
    'Warnings',
    ...extraCols.map((c) => c.name),
  ];

  const rows: SheetCell[][] = [headers.map((h) => ({ v: h, s: styles.header }))];

  sheets.forEach(({ sheet, input, verdict }, i) => {
    const zebra = i % 2 === 1;
    const baseText = zebra ? styles.zebraText : styles.text;
    const baseInt = zebra ? styles.zebraInt : styles.integer;
    const numStyle = factor ? baseText : styles.scientific;

    const from = causeOf(entries, sheet);
    const linkedRef = from?.cause ? (refs.get(from.cause.id) ?? '') : '';
    const severity = matrix.severities.find((s) => s.id === sheet.values[KEY.severity]);
    const sum = sumOf(input, setup);

    const countedLayers = rowsOf(index, sheet.id, 'layer')
      .map((layer) => {
        const given = layerInput(layer, setup);
        if (notCounted(given, setup)) return '';
        const pfd = asChance(given.pfd);
        return pfd === null ? layer.text : `${layer.text} (${formatCredit(pfd, setup)})`;
      })
      .filter(Boolean)
      .join('\n');

    const modifiers = setup.showModifiers
      ? rowsOf(index, sheet.id, 'modifier')
          .map((m) => {
            const raw = m.values[KEY.chance] ?? '';
            const chance = asChance(raw);
            if (chance === null) return raw ? `${m.text} (${raw})` : m.text;
            return `${m.text} (${factor ? `RRF ${times(1 / chance)}` : scientific(chance)})`;
          })
          .join('\n')
      : '';

    const verdictText =
      verdict.state === 'met'
        ? 'Target met'
        : verdict.state === 'short'
          ? `Short by ${times(verdict.factor)}`
          : `Not finished: ${verdict.reason}`;
    const verdictStyle = verdict.state === 'met' ? styles.met : verdict.state === 'short' ? styles.short : styles.muted;
    const silBand = verdict.state === 'short' ? silFor(verdict.factor) : '';
    const warnings = verdict.state === 'incomplete' ? '' : verdict.warnings.join('\n');

    rows.push([
      { v: i + 1, s: baseInt },
      { v: sheet.text, s: baseText },
      { v: linkedRef, s: baseText },
      { v: sheet.detail, s: baseText },
      { v: severity ? `${severity.code} ${severity.name}` : '', s: baseText },
      { v: sheet.values[KEY.event] ?? '', s: baseText },
      { v: formatLopaNumber(sum.frequency, setup), s: numStyle },
      { v: formatLopaNumber(input.target, setup), s: numStyle },
      { v: countedLayers, s: baseText },
      { v: modifiers, s: baseText },
      { v: formatLopaNumber(verdict.state === 'incomplete' ? null : verdict.mitigated, setup), s: numStyle },
      { v: verdictText, s: verdictStyle },
      { v: silBand, s: verdict.state === 'short' ? styles.short : baseText },
      { v: warnings, s: baseText },
      ...extraCols.map((c) => ({ v: ownText(c, sheet), s: baseText })),
    ]);
  });

  const minWidths = [
    9,
    24,
    15,
    28,
    16,
    22,
    18,
    18,
    30,
    24,
    22,
    22,
    16,
    24,
    ...extraCols.map(() => 18),
  ];

  return {
    name,
    rows,
    colWidths: computeColWidths(rows, minWidths, 56),
    freezeHeader: true,
    autoFilter: true,
    landscape: report.landscape,
    paper: report.paper,
  };
}

function buildSafeguardsSheet(
  name: string,
  study: ReturnType<typeof read>,
  styles: StyleSheet,
): SheetSpec {
  const { refs, items, report } = study;
  const causeNodeMap = buildCauseNodeMap(study);
  const guards = [...items.values()].filter((i) => i.ref.startsWith('S'));

  const headers = ['Ref', 'Safeguard', 'Cause Count', 'Linked Cause Refs', 'Nodes'];
  const rows: SheetCell[][] = [headers.map((h) => ({ v: h, s: styles.header }))];

  guards.forEach(({ ref, item, causes }, idx) => {
    const zebra = idx % 2 === 1;
    const baseText = zebra ? styles.zebraText : styles.text;
    const baseInt = zebra ? styles.zebraInt : styles.integer;
    const causeRefs = causes.map((id) => refs.get(id) ?? '').filter(Boolean);
    const nodeNames = [
      ...new Set(
        causes
          .map((id) => causeNodeMap.get(id)?.node.text ?? '')
          .filter(Boolean),
      ),
    ];
    rows.push([
      { v: ref, s: zebra ? styles.zebraText : styles.label },
      { v: item.text, s: baseText },
      { v: causes.length, s: baseInt },
      { v: causeRefs.join(', '), s: baseText },
      { v: nodeNames.join('; '), s: baseText },
    ]);
  });

  return {
    name,
    rows,
    colWidths: computeColWidths(rows, [8, 42, 12, 22, 26], 60),
    freezeHeader: true,
    autoFilter: true,
    landscape: report.landscape,
    paper: report.paper,
  };
}

function buildContentTypesXml(sheetCount: number): string {
  const sheetOverrides = Array.from(
    { length: sheetCount },
    (_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join('');
  return (
    `${XML_DECLARATION}` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    sheetOverrides +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    `</Types>`
  );
}

function buildRootRelsXml(): string {
  return (
    `${XML_DECLARATION}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
    `</Relationships>`
  );
}

function buildWorkbookXml(sheets: SheetSpec[]): string {
  const sheetEls = sheets
    .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  return (
    `${XML_DECLARATION}` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<bookViews><workbookView activeTab="0"/></bookViews>` +
    `<sheets>${sheetEls}</sheets>` +
    `</workbook>`
  );
}

function buildWorkbookRelsXml(sheetCount: number): string {
  const sheetRels = Array.from(
    { length: sheetCount },
    (_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
  ).join('');
  return (
    `${XML_DECLARATION}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheetRels +
    `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId${sheetCount + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `</Relationships>`
  );
}

function buildCorePropsXml(title: string): string {
  const now = new Date().toISOString();
  return (
    `${XML_DECLARATION}` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"` +
    ` xmlns:dc="http://purl.org/dc/elements/1.1/"` +
    ` xmlns:dcterms="http://purl.org/dc/terms/"` +
    ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${escapeXml(title)}</dc:title>` +
    `<dc:creator>Hazwright</dc:creator>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>` +
    `</cp:coreProperties>`
  );
}

function buildAppPropsXml(sheets: SheetSpec[]): string {
  const titles = sheets.map((s) => `<vt:lpstr>${escapeXml(s.name)}</vt:lpstr>`).join('');
  return (
    `${XML_DECLARATION}` +
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"` +
    ` xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
    `<Application>Hazwright</Application>` +
    `<HeadingPairs><vt:vector size="2" baseType="variant">` +
    `<vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant>` +
    `<vt:variant><vt:i4>${sheets.length}</vt:i4></vt:variant>` +
    `</vt:vector></HeadingPairs>` +
    `<TitlesOfParts><vt:vector size="${sheets.length}" baseType="lpstr">${titles}</vt:vector></TitlesOfParts>` +
    `</Properties>`
  );
}

/** Builds an Excel 2007+ (.xlsx) workbook with Summary, Action Register, HAZOP, LOPA, and Safeguards sheets. */
export function makeWorkbook(entries: Entries, studyTitle: string, today: string): Uint8Array {
  const study = read(entries, studyTitle, today);
  const styles = new StyleSheet(study.report.accent);
  const strings = new SharedStrings();
  const usedNames = new Set<string>();
  const name = (label: string) => sanitizeSheetName(label, usedNames);

  const sheets: SheetSpec[] = [
    buildSummarySheet(name('Summary'), study, entries, styles),
    buildActionRegisterSheet(name('Action Register'), study, entries, styles),
    buildHazopSheet(name('HAZOP'), study, entries, styles),
    buildLopaSheet(name('LOPA'), study, entries, styles),
    buildSafeguardsSheet(name('Safeguards'), study, styles),
  ];

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(buildContentTypesXml(sheets.length)),
    '_rels/.rels': strToU8(buildRootRelsXml()),
    'docProps/core.xml': strToU8(buildCorePropsXml(study.words.title || studyTitle)),
    'docProps/app.xml': strToU8(buildAppPropsXml(sheets)),
    'xl/workbook.xml': strToU8(buildWorkbookXml(sheets)),
    'xl/_rels/workbook.xml.rels': strToU8(buildWorkbookRelsXml(sheets.length)),
    'xl/styles.xml': strToU8(styles.toXml()),
  };

  sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(buildWorksheetXml(sheet, strings));
  });

  // Serialize sharedStrings after every worksheet has interned its strings.
  files['xl/sharedStrings.xml'] = strToU8(strings.toXml());

  return zipSync(files, { level: 6 });
}

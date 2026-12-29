// Round-Trip Excel Action Tracking Sync.
// Exports a clean 2-sheet .xlsx workbook ("Action Tracker" + "Instructions") using fflate,
// parses edited .xlsx files back without DOM dependencies (works in browser & Node/Vitest),
// diffs ONLY tracking fields (owner, status, dueDate, closureDate, closureNotes), and builds
// atomic SetValues actions without ever modifying locked HAZOP wording.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { Action } from './api';
import type { Entries, Entry } from './model';
import { read } from './report-content';
import { ratingOf, textOn, type Matrix, type RiskLevel } from './risk';

export type TrackingField = 'owner' | 'status' | 'dueDate' | 'closureDate' | 'closureNotes';

export const TRACKING_KEYS: Record<TrackingField, string> = {
  owner: 'owner',
  status: 'status',
  dueDate: 'dueDate',
  closureDate: 'closureDate',
  closureNotes: 'closureNotes',
};

export const TRACKING_LABELS: Record<TrackingField, string> = {
  owner: 'Owner',
  status: 'Status',
  dueDate: 'Due Date',
  closureDate: 'Closure Date',
  closureNotes: 'Closure Notes',
};

const TRACKING_FIELDS: TrackingField[] = ['owner', 'status', 'dueDate', 'closureDate', 'closureNotes'];

const FIELD_ALIASES: Record<TrackingField, string[]> = {
  owner: ['owner', 'rec.owner', 'col.owner', 'responsible', 'assignee', 'action_owner'],
  status: ['status', 'rec.status', 'col.status', 'action_status'],
  dueDate: ['dueDate', 'due_date', 'due', 'rec.dueDate', 'col.dueDate', 'targetDate', 'target_date'],
  closureDate: ['closureDate', 'closure_date', 'closedDate', 'closed_date', 'rec.closureDate', 'col.closureDate'],
  closureNotes: ['closureNotes', 'closure_notes', 'closeoutNotes', 'closeout_notes', 'rec.closureNotes', 'col.closureNotes'],
};

const PRIORITY_ALIASES = ['priority', 'rec.priority', 'col.priority'];

export type ActionTrackerRow = {
  rowNumber: number;
  hazwrightId: string;
  ref: string;
  node: string;
  deviation: string;
  cause: string;
  recommendation: string;
  priority: string;
  owner: string;
  status: string;
  dueDate: string;
  closureDate: string;
  closureNotes: string;
};

export type ActionFieldDelta = {
  field: TrackingField;
  label: string;
  key: string;
  before: string;
  after: string;
};

export type ActionRowDiff = {
  itemId: string;
  ref: string;
  recommendationText: string;
  matchedBy: 'id' | 'ref';
  rowNumber: number;
  changes: ActionFieldDelta[];
};

export type ActionSyncResult = {
  totalRows: number;
  matchedCount: number;
  unchangedCount: number;
  diffs: ActionRowDiff[];
  unmatchedRows: ActionTrackerRow[];
  ignoredLockedEdits: number;
};

/** Reads a tracking field value from a recommendation's `values` map (checking canonical key then legacy aliases). */
export function readTrackingField(values: Record<string, string>, field: TrackingField): string {
  for (const key of FIELD_ALIASES[field]) {
    const val = values[key];
    if (val !== undefined) return val;
  }
  return '';
}

function readPriority(values: Record<string, string>, fallbackRisk?: RiskLevel): string {
  for (const key of PRIORITY_ALIASES) {
    const val = values[key]?.trim();
    if (val) return val;
  }
  return fallbackRisk?.name ?? '';
}

// ---- OOXML Writer Helpers ----

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAX_CELL_CHARS = 32_767;
const ILLEGAL_XML_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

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

function buildStylesXml(accentHex: string): string {
  const accent = normalizeHex(accentHex, '0f6cbd');
  const accentInk = textOn(`#${accent}`).slice(1).toUpperCase();
  const accentUpper = accent.toUpperCase();

  // Styles:
  // 0: plain
  // 1: locked data cell (light slate tint)
  // 2: editable data cell (white, subtle accent border)
  // 3: locked header (slate)
  // 4: editable header (accent)
  // 5: title
  // 6: bold label
  // 7: instruction text
  return (
    `${XML_DECLARATION}` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="5">` +
    `<font><sz val="10"/><color rgb="FF18212D"/><name val="Calibri"/><family val="2"/></font>` +
    `<font><b/><sz val="10"/><color rgb="FF${accentInk}"/><name val="Calibri"/><family val="2"/></font>` +
    `<font><b/><sz val="10"/><color rgb="FF18212D"/><name val="Calibri"/><family val="2"/></font>` +
    `<font><b/><sz val="13"/><color rgb="FF${accentUpper}"/><name val="Calibri"/><family val="2"/></font>` +
    `<font><sz val="10"/><color rgb="FF4A5567"/><name val="Calibri"/><family val="2"/></font>` +
    `</fonts>` +
    `<fills count="6">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF4F6F9"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF334155"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${accentUpper}"/><bgColor indexed="64"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="3">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border><left style="thin"><color rgb="FFD0D7E2"/></left><right style="thin"><color rgb="FFD0D7E2"/></right><top style="thin"><color rgb="FFD0D7E2"/></top><bottom style="thin"><color rgb="FFD0D7E2"/></bottom><diagonal/></border>` +
    `<border><left style="thin"><color rgb="FF93C5FD"/></left><right style="thin"><color rgb="FF93C5FD"/></right><top style="thin"><color rgb="FF93C5FD"/></top><bottom style="thin"><color rgb="FF93C5FD"/></bottom><diagonal/></border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="8">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="4" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="1" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>` +
    `<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>` +
    `</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`
  );
}

type CellSpec = { v: string; s: number };

function buildSheetXml(
  rows: CellSpec[][],
  colWidths: number[],
  strings: SharedStrings,
  opts: { freezeHeader?: boolean; autoFilter?: boolean; selected?: boolean } = {},
): string {
  const colCount = Math.max(colWidths.length, ...rows.map((r) => r.length), 1);
  const rowCount = Math.max(rows.length, 1);
  const dim = `A1:${cellRef(colCount - 1, rowCount)}`;

  const paneXml = opts.freezeHeader
    ? `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>`
    : '';
  const tabSelected = opts.selected ? ' tabSelected="1"' : '';
  const colsXml = `<cols>${colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('')}</cols>`;

  const rowsXml = rows
    .map((row, r) => {
      const rowNum = r + 1;
      const cells = row
        .map((cell, c) => {
          const ref = cellRef(c, rowNum);
          if (!cell.v) return `<c r="${ref}" s="${cell.s}"/>`;
          const sid = strings.intern(cell.v);
          return `<c r="${ref}" s="${cell.s}" t="s"><v>${sid}</v></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cells}</row>`;
    })
    .join('');

  const autoFilterXml = opts.autoFilter ? `<autoFilter ref="${dim}"/>` : '';

  return (
    `${XML_DECLARATION}` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="${dim}"/>` +
    `<sheetViews><sheetView${tabSelected} workbookViewId="0">${paneXml}</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="18"/>` +
    colsXml +
    `<sheetData>${rowsXml}</sheetData>` +
    autoFilterXml +
    `<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>` +
    `<pageSetup paperSize="1" orientation="landscape"/>` +
    `</worksheet>`
  );
}

function worstRiskForCauses(matrix: Matrix, entries: Entries, causes: string[]): RiskLevel | undefined {
  const stageId = matrix.stages[0]?.id ?? '';
  if (!stageId) return undefined;
  const ranks = causes.flatMap((id) => {
    const cause = entries.get(id);
    return cause ? (ratingOf(matrix, cause, stageId).worst?.risk ?? []) : [];
  });
  return ranks.sort((a, b) => matrix.risks.indexOf(b) - matrix.risks.indexOf(a))[0];
}

export const ACTION_TRACKER_HEADERS = [
  'Hazwright ID',
  'Ref',
  'Node',
  'Deviation',
  'Cause',
  'Recommendation',
  'Priority',
  'Owner',
  'Status',
  'Due Date',
  'Closure Date',
  'Closure Notes',
] as const;

type RecommendationRecord = {
  item: Entry;
  ref: string;
  nodes: string[];
  deviations: string[];
  causes: string[];
  priority: string;
};

function collectRecommendations(entries: Entries, studyTitle: string, today: string): RecommendationRecord[] {
  const study = read(entries, studyTitle, today);
  const { index, matrix, nodes, items } = study;

  const causeMeta = new Map<string, { node: string; deviation: string; cause: string }>();
  for (const { node, number } of nodes) {
    const nodeLabel = `${number}. ${node.text}`.trim();
    index.childrenOf(node.id).forEach((deviation) => {
      index.childrenOf(deviation.id).forEach((cause) => {
        causeMeta.set(cause.id, {
          node: nodeLabel,
          deviation: deviation.text,
          cause: cause.text,
        });
      });
    });
  }

  const seenIds = new Set<string>();
  const records: RecommendationRecord[] = [];

  for (const { ref, item, causes } of items.values()) {
    if (!ref.startsWith('R')) continue;
    seenIds.add(item.id);
    const nodeList = [...new Set(causes.map((id) => causeMeta.get(id)?.node ?? '').filter(Boolean))];
    const devList = [...new Set(causes.map((id) => causeMeta.get(id)?.deviation ?? '').filter(Boolean))];
    const causeList = [...new Set(causes.map((id) => causeMeta.get(id)?.cause ?? '').filter(Boolean))];
    const worst = worstRiskForCauses(matrix, entries, causes);
    records.push({
      item,
      ref,
      nodes: nodeList,
      deviations: devList,
      causes: causeList,
      priority: readPriority(item.values, worst),
    });
  }

  // Also include any unlinked recommendation entries so nothing is silently lost.
  let extraNum = records.length;
  const unlinked = [...entries.values()]
    .filter((e) => e.kind === 'recommendation' && !seenIds.has(e.id))
    .sort((a, b) => a.position - b.position);
  for (const item of unlinked) {
    records.push({
      item,
      ref: `R${++extraNum}`,
      nodes: [],
      deviations: [],
      causes: [],
      priority: readPriority(item.values),
    });
  }

  return records;
}

/**
 * Exports a clean 2-sheet Excel (.xlsx) Action Tracker workbook using fflate.
 * Sheet 1 ("Action Tracker") holds locked HAZOP context columns + editable tracking columns.
 * Sheet 2 ("Instructions") guides plant engineers on safe round-trip editing.
 */
export function exportActionTrackerXlsx(entries: Entries, studyTitle: string, today = ''): Uint8Array {
  const study = read(entries, studyTitle, today);
  const recs = collectRecommendations(entries, studyTitle, today);
  const strings = new SharedStrings();

  // Sheet 1: Action Tracker
  const headerRow: CellSpec[] = ACTION_TRACKER_HEADERS.map((h, i) => ({
    v: h,
    s: i >= 7 ? 4 : 3, // Columns 0..6 locked (slate), 7..11 editable (accent)
  }));

  const dataRows: CellSpec[][] = recs.map((rec) => [
    { v: rec.item.id, s: 1 },
    { v: rec.ref, s: 1 },
    { v: rec.nodes.join('; '), s: 1 },
    { v: rec.deviations.join('; '), s: 1 },
    { v: rec.causes.join('; '), s: 1 },
    { v: rec.item.text, s: 1 },
    { v: rec.priority, s: 1 },
    { v: readTrackingField(rec.item.values, 'owner'), s: 2 },
    { v: readTrackingField(rec.item.values, 'status'), s: 2 },
    { v: readTrackingField(rec.item.values, 'dueDate'), s: 2 },
    { v: readTrackingField(rec.item.values, 'closureDate'), s: 2 },
    { v: readTrackingField(rec.item.values, 'closureNotes'), s: 2 },
  ]);

  const trackerXml = buildSheetXml(
    [headerRow, ...dataRows],
    [22, 8, 22, 20, 28, 40, 14, 18, 14, 14, 14, 34],
    strings,
    { freezeHeader: true, autoFilter: true, selected: true },
  );

  // Sheet 2: Instructions
  const displayTitle = study.words.title || studyTitle || 'HAZOP Study';
  const instructionRows: CellSpec[][] = [
    [{ v: `${displayTitle} — Action Tracker Sync Instructions`, s: 5 }, { v: '', s: 0 }],
    [{ v: '', s: 0 }, { v: '', s: 0 }],
    [{ v: 'Rule', s: 4 }, { v: 'Details', s: 4 }],
    [
      { v: 'Editable columns', s: 6 },
      {
        v: 'Update ONLY the blue-headed tracking columns on the "Action Tracker" sheet: Owner, Status, Due Date, Closure Date, and Closure Notes.',
        s: 7,
      },
    ],
    [
      { v: 'Do NOT change Hazwright ID', s: 6 },
      {
        v: 'Column A ("Hazwright ID") uniquely links each row back to the Hazwright study record. Do not edit, clear, or duplicate these IDs.',
        s: 7,
      },
    ],
    [
      { v: 'Locked HAZOP columns', s: 6 },
      {
        v: 'Node, Deviation, Cause, Recommendation, and Priority are read-only context. Any edits to these columns are ignored during re-import to preserve the approved PHA record.',
        s: 7,
      },
    ],
    [
      { v: 'Recommended Status values', s: 6 },
      { v: 'Open, In Progress, Closed, Deferred, Cancelled.', s: 7 },
    ],
    [
      { v: 'Date format', s: 6 },
      { v: 'Use ISO dates (YYYY-MM-DD, e.g. 2026-06-30) for Due Date and Closure Date.', s: 7 },
    ],
    [
      { v: 'Re-importing into Hazwright', s: 6 },
      {
        v: 'Save this workbook as .xlsx and return it to the study facilitator. Hazwright will preview every field change before applying updates atomically.',
        s: 7,
      },
    ],
  ];

  const instructionsXml = buildSheetXml(instructionRows, [28, 84], strings, { selected: false });

  const now = new Date().toISOString();
  const contentTypesXml =
    `${XML_DECLARATION}` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `</Types>`;

  const rootRelsXml =
    `${XML_DECLARATION}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `</Relationships>`;

  const workbookXml =
    `${XML_DECLARATION}` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<bookViews><workbookView activeTab="0"/></bookViews>` +
    `<sheets>` +
    `<sheet name="Action Tracker" sheetId="1" r:id="rId1"/>` +
    `<sheet name="Instructions" sheetId="2" r:id="rId2"/>` +
    `</sheets>` +
    `</workbook>`;

  const workbookRelsXml =
    `${XML_DECLARATION}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `</Relationships>`;

  const corePropsXml =
    `${XML_DECLARATION}` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"` +
    ` xmlns:dc="http://purl.org/dc/elements/1.1/"` +
    ` xmlns:dcterms="http://purl.org/dc/terms/"` +
    ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${escapeXml(`${displayTitle} - Action Tracker`)}</dc:title>` +
    `<dc:creator>Hazwright</dc:creator>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>` +
    `</cp:coreProperties>`;

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(contentTypesXml),
    '_rels/.rels': strToU8(rootRelsXml),
    'docProps/core.xml': strToU8(corePropsXml),
    'xl/workbook.xml': strToU8(workbookXml),
    'xl/_rels/workbook.xml.rels': strToU8(workbookRelsXml),
    'xl/styles.xml': strToU8(buildStylesXml(study.report.accent)),
    'xl/worksheets/sheet1.xml': strToU8(trackerXml),
    'xl/worksheets/sheet2.xml': strToU8(instructionsXml),
    'xl/sharedStrings.xml': strToU8(strings.toXml()),
  };

  return zipSync(files, { level: 6 });
}

// ---- Pure TS OOXML Reader (Browser & Node/Vitest compatible, zero DOM dependency) ----

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function readAttr(tagAttrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(tagAttrs);
  if (!match) return undefined;
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

function colIndexFromRef(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0]?.toUpperCase() ?? '';
  if (!letters) return -1;
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function extractTextRuns(xmlFragment: string): string {
  const parts: string[] = [];
  const tRe = /<(?:[a-zA-Z0-9_]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRe.exec(xmlFragment)) !== null) {
    parts.push(decodeXmlEntities(m[1] ?? ''));
  }
  return parts.join('');
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<(?:[a-zA-Z0-9_]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    strings.push(extractTextRuns(m[1] ?? ''));
  }
  return strings;
}

function resolveTrackerSheetPath(unzipped: Record<string, Uint8Array>): string {
  const workbookBytes = unzipped['xl/workbook.xml'];
  const relsBytes = unzipped['xl/_rels/workbook.xml.rels'];
  if (workbookBytes && relsBytes) {
    const workbookXml = strFromU8(workbookBytes);
    const relsXml = strFromU8(relsBytes);
    const relTargets = new Map<string, string>();
    const relRe = /<Relationship\s+([^>]*?)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const attrs = rm[1] ?? '';
      const id = readAttr(attrs, 'Id');
      const target = readAttr(attrs, 'Target');
      if (id && target) relTargets.set(id, target);
    }

    const sheetRe = /<(?:[a-zA-Z0-9_]+:)?sheet\s+([^>]*?)\/?>/gi;
    let sm: RegExpExecArray | null;
    let firstTarget: string | null = null;
    while ((sm = sheetRe.exec(workbookXml)) !== null) {
      const attrs = sm[1] ?? '';
      const name = (readAttr(attrs, 'name') ?? '').trim().toLowerCase();
      const rid = readAttr(attrs, 'r:id') ?? readAttr(attrs, 'id');
      const target = rid ? relTargets.get(rid) : undefined;
      if (!target) continue;
      const fullPath = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : `xl/${target}`;
      if (!firstTarget) firstTarget = fullPath;
      if (name === 'action tracker' || name.includes('action')) {
        if (unzipped[fullPath]) return fullPath;
      }
    }
    if (firstTarget && unzipped[firstTarget]) return firstTarget;
  }
  return 'xl/worksheets/sheet1.xml';
}

function parseWorksheetRows(xml: string, sharedStrings: string[]): { rowNumber: number; cells: string[] }[] {
  const rows: { rowNumber: number; cells: string[] }[] = [];
  const rowRe = /<(?:[a-zA-Z0-9_]+:)?row(\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?row>/g;
  let rm: RegExpExecArray | null;
  let fallbackRowNum = 0;

  while ((rm = rowRe.exec(xml)) !== null) {
    fallbackRowNum += 1;
    const rowAttrs = rm[1] ?? '';
    const rowBody = rm[2] ?? '';
    const parsedRowNum = Number(readAttr(rowAttrs, 'r'));
    const rowNumber = Number.isFinite(parsedRowNum) && parsedRowNum > 0 ? parsedRowNum : fallbackRowNum;

    const cells: string[] = [];
    // Matches both self-closing <c .../> and paired <c ...>...</c>
    const cellRe = /<(?:[a-zA-Z0-9_]+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?c>)/g;
    let cm: RegExpExecArray | null;
    let nextCol = 0;

    while ((cm = cellRe.exec(rowBody)) !== null) {
      const cellAttrs = cm[1] ?? '';
      const cellBody = cm[2] ?? '';
      const ref = readAttr(cellAttrs, 'r');
      const col = ref ? colIndexFromRef(ref) : nextCol;
      if (col < 0) continue;
      nextCol = col + 1;

      while (cells.length <= col) cells.push('');

      if (!cellBody) {
        cells[col] = '';
        continue;
      }

      const type = (readAttr(cellAttrs, 't') ?? '').toLowerCase();
      if (type === 'inlinestr') {
        cells[col] = extractTextRuns(cellBody);
      } else {
        const vMatch = /<(?:[a-zA-Z0-9_]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?v>/.exec(cellBody);
        const rawVal = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : '';
        if (type === 's') {
          const idx = Number(rawVal);
          cells[col] = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : '';
        } else if (type === 'b') {
          cells[col] = rawVal === '1' ? 'TRUE' : rawVal === '0' ? 'FALSE' : rawVal;
        } else {
          cells[col] = rawVal;
        }
      }
    }

    rows.push({ rowNumber, cells });
  }

  return rows;
}

/** Converts an Excel serial date number (e.g. 46100) to YYYY-MM-DD if the raw cell value is a pure serial integer. */
function maybeExcelSerialDate(raw: string): string {
  const trimmed = raw.trim();
  if (!/^\d{5}(?:\.\d+)?$/.test(trimmed)) return trimmed;
  const serial = Math.floor(Number(trimmed));
  // Plausible modern Excel dates: 1954-10-04 (20000) through 2119-01-01 (80000)
  if (serial < 20000 || serial > 80000) return trimmed;
  // Excel epoch is 1899-12-30 (accounting for Excel's 1900 leap-year bug).
  const ms = Date.UTC(1899, 11, 30) + serial * 86_400_000;
  const date = new Date(ms);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeHeader(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

type ColumnKey = keyof Omit<ActionTrackerRow, 'rowNumber'>;

const HEADER_TO_COLUMN: Record<string, ColumnKey> = {
  'hazwright id': 'hazwrightId',
  id: 'hazwrightId',
  'record id': 'hazwrightId',
  ref: 'ref',
  reference: 'ref',
  node: 'node',
  nodes: 'node',
  deviation: 'deviation',
  cause: 'cause',
  recommendation: 'recommendation',
  action: 'recommendation',
  priority: 'priority',
  owner: 'owner',
  'action owner': 'owner',
  responsible: 'owner',
  assignee: 'owner',
  status: 'status',
  'due date': 'dueDate',
  due: 'dueDate',
  'target date': 'dueDate',
  'closure date': 'closureDate',
  'closed date': 'closureDate',
  'completion date': 'closureDate',
  'closure notes': 'closureNotes',
  'closeout notes': 'closureNotes',
  'closure comment': 'closureNotes',
  'closure comments': 'closureNotes',
};

/**
 * Parses an Action Tracker .xlsx file into structured rows.
 * Unzips via fflate and parses xl/sharedStrings.xml + sheet1.xml using pure TS XML parsing.
 */
export function parseActionTrackerXlsx(bytes: Uint8Array): ActionTrackerRow[] {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (err) {
    throw new Error(`Invalid .xlsx archive: ${err instanceof Error ? err.message : String(err)}`);
  }

  const sheetPath = resolveTrackerSheetPath(unzipped);
  const sheetBytes = unzipped[sheetPath];
  if (!sheetBytes) {
    throw new Error(`Workbook is missing worksheet "${sheetPath}".`);
  }

  const sharedBytes = unzipped['xl/sharedStrings.xml'];
  const sharedStrings = sharedBytes ? parseSharedStringsXml(strFromU8(sharedBytes)) : [];
  const rawRows = parseWorksheetRows(strFromU8(sheetBytes), sharedStrings);
  if (rawRows.length === 0) return [];

  // Locate header row (first non-empty row, or row containing "Hazwright ID" / "Ref")
  let headerIdx = rawRows.findIndex((r) =>
    r.cells.some((c) => {
      const norm = normalizeHeader(c);
      return norm === 'hazwright id' || norm === 'ref' || norm === 'recommendation';
    }),
  );
  if (headerIdx < 0) headerIdx = 0;

  const headerCells = rawRows[headerIdx]!.cells;
  const colMap = new Map<ColumnKey, number>();
  headerCells.forEach((cell, idx) => {
    const mapped = HEADER_TO_COLUMN[normalizeHeader(cell)];
    if (mapped && !colMap.has(mapped)) colMap.set(mapped, idx);
  });

  // Fallback to positional mapping if headers were stripped
  if (colMap.size === 0) {
    const positional: ColumnKey[] = [
      'hazwrightId',
      'ref',
      'node',
      'deviation',
      'cause',
      'recommendation',
      'priority',
      'owner',
      'status',
      'dueDate',
      'closureDate',
      'closureNotes',
    ];
    positional.forEach((key, idx) => colMap.set(key, idx));
  }

  const get = (cells: string[], key: ColumnKey): string => {
    const idx = colMap.get(key);
    return idx === undefined ? '' : (cells[idx] ?? '');
  };

  const parsed: ActionTrackerRow[] = [];
  for (let i = headerIdx + 1; i < rawRows.length; i++) {
    const { rowNumber, cells } = rawRows[i]!;
    if (cells.every((c) => !c.trim())) continue;
    parsed.push({
      rowNumber,
      hazwrightId: get(cells, 'hazwrightId').trim(),
      ref: get(cells, 'ref').trim(),
      node: get(cells, 'node').trim(),
      deviation: get(cells, 'deviation').trim(),
      cause: get(cells, 'cause').trim(),
      recommendation: get(cells, 'recommendation').trim(),
      priority: get(cells, 'priority').trim(),
      owner: get(cells, 'owner').trim(),
      status: get(cells, 'status').trim(),
      dueDate: maybeExcelSerialDate(get(cells, 'dueDate')),
      closureDate: maybeExcelSerialDate(get(cells, 'closureDate')),
      closureNotes: get(cells, 'closureNotes').trim(),
    });
  }

  return parsed;
}

// ---- Diffing & Action Building ----

/**
 * Matches imported tracker rows against study recommendations (by Hazwright ID, fallback Ref)
 * and computes exact deltas ONLY on tracking fields (owner, status, dueDate, closureDate, closureNotes).
 * Locked HAZOP fields (cause, consequence, safeguard, recommendation wording) are NEVER modified.
 */
export function diffActionTracker(entries: Entries, rows: ActionTrackerRow[]): ActionSyncResult {
  const recs = collectRecommendations(entries, '', '');
  const byId = new Map<string, RecommendationRecord>();
  const byRef = new Map<string, RecommendationRecord>();
  for (const rec of recs) {
    byId.set(rec.item.id, rec);
    byRef.set(rec.ref.trim().toUpperCase(), rec);
  }

  const diffs: ActionRowDiff[] = [];
  const unmatchedRows: ActionTrackerRow[] = [];
  let matchedCount = 0;
  let unchangedCount = 0;
  let ignoredLockedEdits = 0;

  for (const row of rows) {
    let rec: RecommendationRecord | undefined;
    let matchedBy: 'id' | 'ref' = 'id';

    if (row.hazwrightId && byId.has(row.hazwrightId)) {
      rec = byId.get(row.hazwrightId);
      matchedBy = 'id';
    } else if (row.ref && byRef.has(row.ref.trim().toUpperCase())) {
      rec = byRef.get(row.ref.trim().toUpperCase());
      matchedBy = 'ref';
    }

    if (!rec) {
      unmatchedRows.push(row);
      continue;
    }

    matchedCount += 1;

    // Detect if the engineer edited the locked recommendation wording (for audit notice only; never applied).
    if (row.recommendation && row.recommendation.trim() !== rec.item.text.trim()) {
      ignoredLockedEdits += 1;
    }

    const changes: ActionFieldDelta[] = [];
    for (const field of TRACKING_FIELDS) {
      const before = readTrackingField(rec.item.values, field).trim();
      const after = row[field].trim();
      if (before !== after) {
        changes.push({
          field,
          label: TRACKING_LABELS[field],
          key: TRACKING_KEYS[field],
          before,
          after,
        });
      }
    }

    if (changes.length > 0) {
      diffs.push({
        itemId: rec.item.id,
        ref: rec.ref,
        recommendationText: rec.item.text,
        matchedBy,
        rowNumber: row.rowNumber,
        changes,
      });
    } else {
      unchangedCount += 1;
    }
  }

  return {
    totalRows: rows.length,
    matchedCount,
    unchangedCount,
    diffs,
    unmatchedRows,
    ignoredLockedEdits,
  };
}

/**
 * Produces `setValues` actions (suitable for `Action::Batch`) updating ONLY the selected
 * recommendations' tracking fields. Locked HAZOP fields and non-recommendation entries are never touched.
 */
export function buildActionSyncActions(entries: Entries, selectedDiffs: readonly ActionRowDiff[]): Action[] {
  const actions: Action[] = [];
  for (const diff of selectedDiffs) {
    const entry = entries.get(diff.itemId);
    if (!entry || entry.kind !== 'recommendation') continue;
    const values: Record<string, string> = {};
    for (const delta of diff.changes) {
      if (delta.key === TRACKING_KEYS[delta.field]) {
        values[delta.key] = delta.after;
      }
    }
    if (Object.keys(values).length > 0) {
      actions.push({ do: 'setValues', id: diff.itemId, values });
    }
  }
  return actions;
}

/** Wraps selected tracking updates in a single atomic undoable `batch` action. */
export function buildActionSyncBatch(entries: Entries, selectedDiffs: readonly ActionRowDiff[]): Action | null {
  const actions = buildActionSyncActions(entries, selectedDiffs);
  if (actions.length === 0) return null;
  const label =
    actions.length === 1 ? 'sync 1 action tracker row' : `sync ${actions.length} action tracker rows`;
  return { do: 'batch', label, actions };
}

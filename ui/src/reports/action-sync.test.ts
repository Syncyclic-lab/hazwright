import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import {
  ACTION_TRACKER_HEADERS,
  buildActionSyncActions,
  buildActionSyncBatch,
  diffActionTracker,
  exportActionTrackerXlsx,
  parseActionTrackerXlsx,
} from './action-sync';
import { toEntries, type Entry } from '../study/model';
import { EMPTY } from '../study/report';
import { subrowStudy } from '../study/walk-fixture';

let next = 0;
const entry = (kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id: `${kind}-${next++}`,
  kind,
  parent: null,
  item: null,
  position: next,
  text: '',
  detail: '',
  values: {},
  ...more,
});

function parseXmlStrict(name: string, bytes: Uint8Array): Document {
  const xml = strFromU8(bytes);
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (level, msg) => {
      errors.push(`${name} [${level}]: ${msg}`);
    },
  }).parseFromString(xml, 'application/xml') as unknown as Document;
  expect(errors, `XML parse errors in ${name}`).toEqual([]);
  return doc;
}

function buildTestStudy() {
  next = 0;
  const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });

  const matrix = {
    severities: [
      { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
      { id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null },
    ],
    likelihoods: [
      { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
      { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
    ],
    risks: [
      { id: 'low', name: 'Low', color: '#dcfce7', action: 'Accept' },
      { id: 'high', name: 'High', color: '#dc2626', action: 'Act now' },
    ],
    categories: [{ id: 'people', name: 'People' }],
    stages: [{ id: 'before', name: 'Before' }],
    cells: [
      ['low', 'high'],
      ['high', 'high'],
    ],
    severityOnRows: false,
    locked: false,
  };

  const node1 = entry('node', { id: 'node-1', text: 'Separator V-101' });
  const dev1 = entry('deviation', { id: 'dev-1', parent: node1.id, text: 'High level' });
  const cause1 = entry('scenario', {
    id: 'cause-1',
    parent: dev1.id,
    text: 'LV-101 fails closed',
    detail: 'Overfill to flare',
    values: { 'risk.before.l': 'l3', 'risk.before.s.people': 's4' },
  });

  const rec1 = entry('recommendation', {
    id: 'rec-101',
    text: 'Verify LSHH-103 proof test interval & setpoint',
    values: {
      owner: 'M. Rivera',
      status: 'Open',
      dueDate: '2026-09-01',
      closureDate: '',
      closureNotes: '',
    },
  });
  const rec2 = entry('recommendation', {
    id: 'rec-102',
    text: 'Install redundant level transmitter LT-104',
    values: {
      owner: 'A. Chen',
      status: 'In Progress',
      dueDate: '2026-10-15',
    },
  });

  const link1 = entry('link', { parent: cause1.id, item: rec1.id });
  const link2 = entry('link', { parent: cause1.id, item: rec2.id });

  return toEntries([
    setting('setup:matrix', matrix),
    setting('setup:hazop', { columns: [], nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
    setting('setup:report', EMPTY),
    node1,
    dev1,
    cause1,
    rec1,
    rec2,
    link1,
    link2,
  ]);
}

/** Builds a minimal custom .xlsx with inlineStr / sharedStrings / numeric cells for parser edge-case testing. */
function buildCustomXlsx(sheetXml: string, sharedStringsXml?: string): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'xl/worksheets/sheet1.xml': strToU8(sheetXml),
  };
  if (sharedStringsXml) {
    files['xl/sharedStrings.xml'] = strToU8(sharedStringsXml);
  }
  return zipSync(files);
}

describe('Round-Trip Excel Action Tracking Sync', () => {
  test('exportActionTrackerXlsx produces a valid 2-sheet OOXML workbook with Action Tracker and Instructions', () => {
    const entries = buildTestStudy();
    const bytes = exportActionTrackerXlsx(entries, 'Unit 100 HAZOP', '2026-12-29');
    const unzipped = unzipSync(bytes);

    expect(Object.keys(unzipped)).toContain('xl/worksheets/sheet1.xml');
    expect(Object.keys(unzipped)).toContain('xl/worksheets/sheet2.xml');
    expect(Object.keys(unzipped)).toContain('xl/sharedStrings.xml');
    expect(Object.keys(unzipped)).toContain('xl/workbook.xml');

    // Every XML file must be strictly well-formed
    for (const [name, content] of Object.entries(unzipped)) {
      if (name.endsWith('.xml') || name.endsWith('.rels')) {
        parseXmlStrict(name, content);
      }
    }

    const workbookXml = strFromU8(unzipped['xl/workbook.xml']!);
    expect(workbookXml).toContain('name="Action Tracker"');
    expect(workbookXml).toContain('name="Instructions"');

    const rows = parseActionTrackerXlsx(bytes);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      hazwrightId: 'rec-101',
      ref: 'R1',
      node: '1. Separator V-101',
      deviation: 'High level',
      cause: 'LV-101 fails closed → Overfill to flare',
      recommendation: 'Verify LSHH-103 proof test interval & setpoint',
      priority: 'High',
      owner: 'M. Rivera',
      status: 'Open',
      dueDate: '2026-09-01',
      closureDate: '',
      closureNotes: '',
    });
    expect(rows[1]).toMatchObject({
      hazwrightId: 'rec-102',
      ref: 'R2',
      owner: 'A. Chen',
      status: 'In Progress',
      dueDate: '2026-10-15',
    });

    // Re-importing unmodified workbook yields ZERO diffs
    const unmodifiedDiff = diffActionTracker(entries, rows);
    expect(unmodifiedDiff.matchedCount).toBe(2);
    expect(unmodifiedDiff.unchangedCount).toBe(2);
    expect(unmodifiedDiff.diffs).toHaveLength(0);
    expect(unmodifiedDiff.unmatchedRows).toHaveLength(0);
  });

  test('full round-trip: export -> modify tracking & locked fields -> re-import -> diff -> build SetValues actions', () => {
    const entries = buildTestStudy();
    const exportedBytes = exportActionTrackerXlsx(entries, 'Unit 100 HAZOP', '2026-12-29');

    // Simulate a plant engineer opening the .xlsx, editing shared strings / cells:
    // - Updates rec-101: Owner -> "J. Singh", Status -> "Closed", Closure Date -> "2026-08-20", Closure Notes -> "Verified per WO-991"
    // - Attempts to alter locked Recommendation wording on rec-101 (must be ignored!)
    // - Leaves rec-102 unchanged
    const unzipped = unzipSync(exportedBytes);
    const modifiedSheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      ${ACTION_TRACKER_HEADERS.map((h, i) => `<c r="${String.fromCharCode(65 + i)}1" t="inlineStr"><is><t>${h}</t></is></c>`).join('')}
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>rec-101</t></is></c>
      <c r="B2" t="inlineStr"><is><t>R1</t></is></c>
      <c r="C2" t="inlineStr"><is><t>1. Separator V-101</t></is></c>
      <c r="D2" t="inlineStr"><is><t>High level</t></is></c>
      <c r="E2" t="inlineStr"><is><t>TAMPERED CAUSE</t></is></c>
      <c r="F2" t="inlineStr"><is><t>TAMPERED RECOMMENDATION WORDING</t></is></c>
      <c r="G2" t="inlineStr"><is><t>Low</t></is></c>
      <c r="H2" t="inlineStr"><is><t>J. Singh</t></is></c>
      <c r="I2" t="inlineStr"><is><t>Closed</t></is></c>
      <c r="J2" t="inlineStr"><is><t>2026-09-01</t></is></c>
      <c r="K2" t="inlineStr"><is><t>2026-08-20</t></is></c>
      <c r="L2" t="inlineStr"><is><t>Verified per WO-991 &amp; signed off</t></is></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>rec-102</t></is></c>
      <c r="B3" t="inlineStr"><is><t>R2</t></is></c>
      <c r="F3" t="inlineStr"><is><t>Install redundant level transmitter LT-104</t></is></c>
      <c r="H3" t="inlineStr"><is><t>A. Chen</t></is></c>
      <c r="I3" t="inlineStr"><is><t>In Progress</t></is></c>
      <c r="J3" t="inlineStr"><is><t>2026-10-15</t></is></c>
    </row>
  </sheetData>
</worksheet>`;

    unzipped['xl/worksheets/sheet1.xml'] = strToU8(modifiedSheet1);
    const modifiedBytes = zipSync(unzipped);

    const parsedRows = parseActionTrackerXlsx(modifiedBytes);
    expect(parsedRows).toHaveLength(2);
    expect(parsedRows[0]!.closureNotes).toBe('Verified per WO-991 & signed off');

    const syncResult = diffActionTracker(entries, parsedRows);
    expect(syncResult.matchedCount).toBe(2);
    expect(syncResult.unchangedCount).toBe(1);
    expect(syncResult.unmatchedRows).toHaveLength(0);
    expect(syncResult.ignoredLockedEdits).toBe(1);
    expect(syncResult.diffs).toHaveLength(1);

    const diff = syncResult.diffs[0]!;
    expect(diff.itemId).toBe('rec-101');
    expect(diff.ref).toBe('R1');
    expect(diff.matchedBy).toBe('id');
    expect(diff.changes).toEqual([
      { field: 'owner', label: 'Owner', key: 'owner', before: 'M. Rivera', after: 'J. Singh' },
      { field: 'status', label: 'Status', key: 'status', before: 'Open', after: 'Closed' },
      { field: 'closureDate', label: 'Closure Date', key: 'closureDate', before: '', after: '2026-08-20' },
      {
        field: 'closureNotes',
        label: 'Closure Notes',
        key: 'closureNotes',
        before: '',
        after: 'Verified per WO-991 & signed off',
      },
    ]);

    const actions = buildActionSyncActions(entries, syncResult.diffs);
    expect(actions).toEqual([
      {
        do: 'setValues',
        id: 'rec-101',
        values: {
          owner: 'J. Singh',
          status: 'Closed',
          closureDate: '2026-08-20',
          closureNotes: 'Verified per WO-991 & signed off',
        },
      },
    ]);

    const batch = buildActionSyncBatch(entries, syncResult.diffs);
    expect(batch).toEqual({
      do: 'batch',
      label: 'update 1 row from the action tracker',
      actions,
    });
  });

  test('parses rich-text sharedStrings, sparse/empty cells, Excel serial dates, strict ID matching, opt-in Ref fallback, and ignores omitted columns', () => {
    const entries = buildTestStudy();
    const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">
  <si><t>Hazwright ID</t></si>
  <si><t>Ref</t></si>
  <si><t>Owner</t></si>
  <si><t>Due Date</t></si>
  <si><r><t>R</t></r><r><t>2</t></r></si>
  <si><r><t>Dr. </t></r><r><t>Patel</t></r></si>
</sst>`;

    // Notice row 2 omits A2 (Hazwright ID) and has Ref "R2",
    // and puts Excel serial date 46100 (2026-03-19) in D2!
    // Also notice the sheet omits the "Status", "Closure Date", and "Closure Notes" columns completely.
    // Row 3 is an unknown ID/ref that should land in unmatchedRows.
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="s"><v>2</v></c>
      <c r="D1" t="s"><v>3</v></c>
    </row>
    <row r="2">
      <c r="B2" t="s"><v>4</v></c>
      <c r="C2" t="s"><v>5</v></c>
      <c r="D2"><v>46100</v></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>nonexistent-id</t></is></c>
      <c r="B3" t="inlineStr"><is><t>R999</t></is></c>
      <c r="C3" t="inlineStr"><is><t>Someone</t></is></c>
    </row>
  </sheetData>
</worksheet>`;

    const rows = parseActionTrackerXlsx(buildCustomXlsx(sheetXml, sharedStringsXml));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      hazwrightId: '',
      ref: 'R2',
      owner: 'Dr. Patel',
      dueDate: '2026-03-19',
      presentFields: ['owner', 'dueDate'],
    });

    // C3: By default (allowRefFallback = false), Ref-only rows are NOT matched
    const strictResult = diffActionTracker(entries, rows);
    expect(strictResult.matchedCount).toBe(0);
    expect(strictResult.diffs).toHaveLength(0);
    expect(strictResult.unmatchedRows).toHaveLength(2);

    // C3: With allowRefFallback: true, Ref-only row matches R2
    // C2: Omitted Status column is NOT proposed to be blanked!
    const fallbackResult = diffActionTracker(entries, rows, { allowRefFallback: true });
    expect(fallbackResult.matchedCount).toBe(1);
    expect(fallbackResult.unmatchedRows).toHaveLength(1);
    expect(fallbackResult.unmatchedRows[0]!.ref).toBe('R999');
    expect(fallbackResult.diffs[0]!.itemId).toBe('rec-102');
    expect(fallbackResult.diffs[0]!.matchedBy).toBe('ref');
    expect(fallbackResult.diffs[0]!.changes.map((c) => [c.field, c.after])).toEqual([
      ['owner', 'Dr. Patel'],
      ['dueDate', '2026-03-19'],
    ]);
  });

  test('never proposes blanking fields whose columns were deleted from the spreadsheet (C2)', () => {
    const entries = buildTestStudy();
    // Sheet only includes Hazwright ID and Status; Owner and Due Date columns were deleted by the user.
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>Hazwright ID</t></is></c>
      <c r="B1" t="inlineStr"><is><t>Status</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>rec-101</t></is></c>
      <c r="B2" t="inlineStr"><is><t>Closed</t></is></c>
    </row>
  </sheetData>
</worksheet>`;
    const rows = parseActionTrackerXlsx(buildCustomXlsx(sheetXml));
    expect(rows[0]!.presentFields).toEqual(['status']);

    const result = diffActionTracker(entries, rows);
    expect(result.matchedCount).toBe(1);
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0]!.changes).toEqual([
      { field: 'status', label: 'Status', key: 'status', before: 'Open', after: 'Closed' },
    ]);
  });

  test('throws a clear error on corrupted .xlsx bytes', () => {
    expect(() => parseActionTrackerXlsx(new Uint8Array([1, 2, 3, 4]))).toThrow(/Invalid \.xlsx archive/i);
  });

  test('exports sub-row recommendation context with cause wording + consequence from parent cause record', () => {
    const entries = subrowStudy();
    const bytes = exportActionTrackerXlsx(entries, 'Feed Drum HAZOP', '2026-06-15');
    const rows = parseActionTrackerXlsx(bytes);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hazwrightId: 'r1',
      ref: 'R1',
      node: '1. Feed drum',
      deviation: 'High level',
      cause: 'Level transmitter reads low → Liquid carry-over to compressor',
      recommendation: 'Add independent level transmitter',
    });
  });
});

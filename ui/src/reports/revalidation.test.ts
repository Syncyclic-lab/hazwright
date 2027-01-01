import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { Entries, Entry } from '../study/model';
import type { Matrix } from '../study/risk';
import { entry, subrowRecords } from '../study/walk-fixture';
import { ATTACHMENTS_ID, REVALIDATION_ID, addAttachment, addMoc, attachmentsOf, createDefaultAttachmentsData, createDefaultRevalidationData, formatAttachmentsForReport, formatRevalidationChangeLog, mergeImportedMocs, newMocItem, newReportAttachment, parseAttachmentFile, parseAttachmentsData, parseMocList, parseRevalidationData, removeAttachment, removeMoc, reorderAttachment, revalidationOf, serializeAttachmentsData, serializeRevalidationData, setMocNodeLink, toggleAttachmentInReport, updateMoc, updateRevalidationMeta } from './revalidation';
import { diffStudies } from './revalidation-diff';
import { type StudyRecord } from '../study/model';

function rec(partial: Partial<Entry> & Pick<Entry, 'id' | 'kind'>): StudyRecord {
  return {
    parent: null,
    item: null,
    position: 0,
    text: '',
    detail: '',
    values: {},
    ...partial,
  };
}

function sampleMatrix(): Matrix {
  return {
    severities: [
      { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
      { id: 's2', code: '2', name: 'Moderate', description: '', byCategory: {}, perYear: null },
      { id: 's3', code: '3', name: 'Major', description: '', byCategory: {}, perYear: null },
    ],
    likelihoods: [
      { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
      { id: 'l2', code: 'B', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 },
      { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
    ],
    risks: [
      { id: 'r-low', name: 'Low', color: '#22c55e', action: '' },
      { id: 'r-med', name: 'Medium', color: '#f59e0b', action: '' },
      { id: 'r-high', name: 'High', color: '#ef4444', action: '' },
    ],
    categories: [{ id: 'safety', name: 'Safety' }],
    stages: [
      { id: 'before', name: 'Initial Risk' },
      { id: 'after', name: 'Residual Risk' },
    ],
    cells: [
      ['r-low', 'r-low', 'r-med'],
      ['r-low', 'r-med', 'r-high'],
      ['r-med', 'r-high', 'r-high'],
    ],
    severityOnRows: false,
    locked: false,
  };
}

function buildSampleXlsx(): Uint8Array {
  const sharedStrings = [
    'MOC Number',
    'Title',
    'Effective Date',
    'Affected Nodes/Equipment',
    'Status',
    'Summary',
    'Reviewer',
    'MOC-2024-001',
    'Install high-level trip & alarm on V-101',
    'Node 1 / V-101',
    'Implemented',
    'Adds SIL-2 LSHH-101 interlock',
    'J. Rivera',
    'MOC-2025-014',
    'Bypass line upgrade on P-202',
    'Node 2 / P-202',
    'Open',
    'Updated relief sizing',
    'A. Patel',
  ];

  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const sstXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('') +
    `</sst>`;

  // Row 1: headers (A1:G1)
  // Row 2: MOC-2024-001 with Excel serial date 45323 -> 2024-02-01
  // Row 3: MOC-2025-014 with inlineStr date "2025-06-15"
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    `<row r="1">` +
    `<c r="A1" t="s"><v>0</v></c>` +
    `<c r="B1" t="s"><v>1</v></c>` +
    `<c r="C1" t="s"><v>2</v></c>` +
    `<c r="D1" t="s"><v>3</v></c>` +
    `<c r="E1" t="s"><v>4</v></c>` +
    `<c r="F1" t="s"><v>5</v></c>` +
    `<c r="G1" t="s"><v>6</v></c>` +
    `</row>` +
    `<row r="2">` +
    `<c r="A2" t="s"><v>7</v></c>` +
    `<c r="B2" t="s"><v>8</v></c>` +
    `<c r="C2"><v>45323</v></c>` +
    `<c r="D2" t="s"><v>9</v></c>` +
    `<c r="E2" t="s"><v>10</v></c>` +
    `<c r="F2" t="s"><v>11</v></c>` +
    `<c r="G2" t="s"><v>12</v></c>` +
    `</row>` +
    `<row r="3">` +
    `<c r="A3" t="s"><v>13</v></c>` +
    `<c r="B3" t="s"><v>14</v></c>` +
    `<c r="C3" t="inlineStr"><is><t>2025-06-15</t></is></c>` +
    `<c r="D3" t="s"><v>15</v></c>` +
    `<c r="E3" t="s"><v>16</v></c>` +
    `<c r="F3" t="s"><v>17</v></c>` +
    `<c r="G3" t="s"><v>18</v></c>` +
    `</row>` +
    `</sheetData></worksheet>`;

  return zipSync({
    'xl/sharedStrings.xml': strToU8(sstXml),
    'xl/worksheets/sheet1.xml': strToU8(sheetXml),
  });
}

describe('diffStudies & formatRevalidationChangeLog', () => {
  it('detects added/removed/modified nodes, modified causes, safeguard changes, risk shifts, and recommendation lifecycles', () => {
    const matrixEntry = rec({
      id: 'setup:matrix',
      kind: 'setup',
      detail: JSON.stringify(sampleMatrix()),
    });

    const baseline: StudyRecord[] = [
      matrixEntry,
      // Node 1: will be modified (cause edited, safeguard added/removed, risk decreased)
      rec({ id: 'n1', kind: 'node', position: 0, text: 'Node 1: Feed Surge Drum', detail: 'Maintain 50% level' }),
      rec({ id: 'd1', kind: 'deviation', parent: 'n1', position: 0, text: 'High level' }),
      rec({
        id: 'sc1',
        kind: 'scenario',
        parent: 'd1',
        position: 0,
        text: 'LIC-101 fails closed',
        detail: 'Drum overfills to flare knockout',
        values: {
          'risk.before.l': 'l3',
          'risk.before.s.safety': 's3',
          'risk.after.l': 'l2',
          'risk.after.s.safety': 's3', // 3B High
        },
      }),
      rec({ id: 'sg-old', kind: 'safeguard', text: 'LAH-101 high level alarm' }),
      rec({ id: 'sg-removed', kind: 'safeguard', text: 'Manual field level gauge' }),
      rec({ id: 'l-sg1', kind: 'link', parent: 'sc1', item: 'sg-old', position: 0 }),
      rec({ id: 'l-sg2', kind: 'link', parent: 'sc1', item: 'sg-removed', position: 1 }),

      // Node 2: will be removed
      rec({ id: 'n2', kind: 'node', position: 1, text: 'Node 2: Legacy Preheater', detail: 'Preheat feed' }),

      // Node 3: unchanged (matched by normalized text even with new ID in current)
      rec({ id: 'n3-base', kind: 'node', position: 2, text: 'Node 3: Utility Water', detail: 'Cooling supply' }),

      // Baseline recommendations
      rec({
        id: 'rec-closed',
        kind: 'recommendation',
        text: 'Install independent LSHH-101 trip',
        values: { status: 'Open', owner: 'Engineering', dueDate: '2024-06-01' },
      }),
      rec({
        id: 'rec-overdue',
        kind: 'recommendation',
        text: 'Update abnormal operating procedure AOP-12',
        values: { status: 'Open', owner: 'Operations', dueDate: '2025-01-15' },
      }),
      rec({
        id: 'rec-open',
        kind: 'recommendation',
        text: 'Verify PSV-101 relief capacity in next turnaround',
        values: { status: 'In Progress', owner: 'Reliability', dueDate: '2027-06-01' },
      }),
      rec({ id: 'l-r1', kind: 'link', parent: 'sc1', item: 'rec-closed', position: 2 }),
      rec({ id: 'l-r2', kind: 'link', parent: 'sc1', item: 'rec-overdue', position: 3 }),
      rec({ id: 'l-r3', kind: 'link', parent: 'sc1', item: 'rec-open', position: 4 }),
    ];

    const current: StudyRecord[] = [
      matrixEntry,
      // Node 1: modified intent, modified cause, safeguard swapped, residual risk lowered from 3B High -> 3A Medium
      rec({
        id: 'n1',
        kind: 'node',
        position: 0,
        text: 'Node 1: Feed Surge Drum',
        detail: 'Maintain 50% level at 45 psig',
      }),
      rec({ id: 'd1', kind: 'deviation', parent: 'n1', position: 0, text: 'High level' }),
      rec({
        id: 'sc1',
        kind: 'scenario',
        parent: 'd1',
        position: 0,
        text: 'LIC-101 control valve fails closed',
        detail: 'Drum overfills to flare knockout',
        values: {
          'risk.before.l': 'l3',
          'risk.before.s.safety': 's3',
          'risk.after.l': 'l1',
          'risk.after.s.safety': 's3', // 3A Medium (decreased!)
        },
      }),
      rec({ id: 'sg-old-renamed-id', kind: 'safeguard', text: '  LAH-101  High Level Alarm ' }), // normalized match -> unchanged
      rec({ id: 'sg-new', kind: 'safeguard', text: 'LSHH-101 SIL-2 high-high level interlock' }),
      rec({ id: 'l-sg1c', kind: 'link', parent: 'sc1', item: 'sg-old-renamed-id', position: 0 }),
      rec({ id: 'l-sg3c', kind: 'link', parent: 'sc1', item: 'sg-new', position: 1 }),

      // Node 3: unchanged (different ID, same normalized text)
      rec({ id: 'n3-curr', kind: 'node', position: 1, text: '  node 3: utility water ', detail: 'Cooling supply' }),

      // Node 4: newly added
      rec({ id: 'n4', kind: 'node', position: 2, text: 'Node 4: New Scrubber Column', detail: 'Caustic scrub' }),
      rec({ id: 'd4', kind: 'deviation', parent: 'n4', position: 0, text: 'No flow' }),
      rec({ id: 'sc4', kind: 'scenario', parent: 'd4', position: 0, text: 'Caustic pump P-401 trips', detail: 'Acid gas breakthrough' }),

      // Current recommendations
      rec({
        id: 'rec-closed',
        kind: 'recommendation',
        text: 'Install independent LSHH-101 trip',
        values: { status: 'Closed', owner: 'Engineering', dueDate: '2024-06-01' },
      }),
      rec({
        id: 'rec-overdue',
        kind: 'recommendation',
        text: 'Update abnormal operating procedure AOP-12',
        values: { status: 'Open', owner: 'Operations', dueDate: '2025-01-15' },
      }),
      rec({
        id: 'rec-open',
        kind: 'recommendation',
        text: 'Verify PSV-101 relief capacity in next turnaround',
        values: { status: 'In Progress', owner: 'Reliability', dueDate: '2027-06-01' },
      }),
      rec({
        id: 'rec-new',
        kind: 'recommendation',
        text: 'Add low-flow alarm on caustic circulation loop',
        values: { status: 'Open', owner: 'I&E', dueDate: '2026-12-01' },
      }),
      rec({ id: 'l-r1c', kind: 'link', parent: 'sc1', item: 'rec-closed', position: 2 }),
      rec({ id: 'l-r2c', kind: 'link', parent: 'sc1', item: 'rec-overdue', position: 3 }),
      rec({ id: 'l-r3c', kind: 'link', parent: 'sc1', item: 'rec-open', position: 4 }),
      rec({ id: 'l-r4c', kind: 'link', parent: 'sc4', item: 'rec-new', position: 0 }),
    ];

    const diff = diffStudies(baseline, current, { today: '2026-06-15' });

    expect(diff.summary.nodesAdded).toBe(1);
    expect(diff.summary.nodesRemoved).toBe(1);
    expect(diff.summary.nodesModified).toBe(1);
    expect(diff.summary.nodesUnchanged).toBe(1);

    expect(diff.summary.causesAdded).toBe(1);
    expect(diff.summary.causesModified).toBe(1);
    expect(diff.summary.causesRemoved).toBe(0);

    expect(diff.summary.safeguardsAdded).toBe(1);
    expect(diff.summary.safeguardsRemoved).toBe(1);
    expect(diff.safeguards.find((s) => s.status === 'added')?.text).toContain('LSHH-101');
    expect(diff.safeguards.find((s) => s.status === 'removed')?.text).toContain('Manual field level gauge');

    expect(diff.summary.riskRatingsChanged).toBe(1);
    expect(diff.summary.riskDecreased).toBe(1);
    expect(diff.summary.riskIncreased).toBe(0);
    expect(diff.riskChanges[0]?.beforeRating).toBe('3B High');
    expect(diff.riskChanges[0]?.afterRating).toBe('3A Medium');

    expect(diff.summary.recommendationsAdded).toBe(1);
    expect(diff.summary.recommendationsClosed).toBe(1);
    expect(diff.summary.recommendationsStillOpen).toBe(2);
    expect(diff.summary.recommendationsOverdue).toBe(1);

    const overdueRec = diff.recommendations.find((r) => r.lifecycle === 'overdue');
    expect(overdueRec?.text).toContain('AOP-12');
    expect(overdueRec?.isOverdue).toBe(true);
    expect(overdueRec?.daysOverdue).toBeGreaterThan(500);

    // Format audit-ready Change Log
    const log = formatRevalidationChangeLog(diff, {
      studyTitle: 'Unit 400 HAZOP',
      baselineLabel: '2021 Baseline Study',
      baselineDate: '2021-06-15',
      revalidationDate: '2026-06-15',
      facilitator: 'K. Crosby',
      mocs: [
        newMocItem({
          mocNumber: 'MOC-2024-001',
          title: 'Install LSHH-101',
          date: '2024-02-01',
          status: 'Implemented',
          affectedNodes: 'Node 1',
          reviewer: 'J. Rivera',
        }),
      ],
    });

    expect(log.markdown).toContain('# PHA 5-Year Revalidation Change Log — Unit 400 HAZOP');
    expect(log.markdown).toContain('## 1. Executive Summary');
    expect(log.markdown).toContain('## 5. Risk Rating Changes');
    expect(log.markdown).toContain('3B High');
    expect(log.markdown).toContain('3A Medium');
    expect(log.markdown).toContain('OVERDUE');
    expect(log.markdown).toContain('MOC-2024-001');
    expect(log.sections.length).toBe(7);
    expect(log.sections[0]?.table?.headers).toContain('Category');
  });

  it('matches renamed nodes by node number and detects modified causes when IDs differ', () => {
    const baseline: StudyRecord[] = [
      rec({ id: 'b-n1', kind: 'node', text: 'Node 7: Reactor Vessel', detail: 'Exothermic reaction' }),
      rec({ id: 'b-d1', kind: 'deviation', parent: 'b-n1', text: 'High temperature' }),
      rec({
        id: 'b-sc1',
        kind: 'scenario',
        parent: 'b-d1',
        text: 'Cooling water valve closes',
        detail: 'Runaway reaction and vessel rupture',
      }),
    ];
    const current: StudyRecord[] = [
      rec({ id: 'c-n1', kind: 'node', text: 'Node 7: Main Reactor R-701', detail: 'Exothermic reaction' }),
      rec({ id: 'c-d1', kind: 'deviation', parent: 'c-n1', text: 'High temperature' }),
      rec({
        id: 'c-sc1',
        kind: 'scenario',
        parent: 'c-d1',
        text: 'Cooling water control valve TV-701 fails closed',
        detail: 'Runaway reaction and vessel rupture',
      }),
    ];

    const diff = diffStudies(baseline, current, { today: '2026-06-15' });
    expect(diff.summary.nodesModified).toBe(1);
    expect(diff.summary.nodesAdded).toBe(0);
    expect(diff.summary.nodesRemoved).toBe(0);
    expect(diff.summary.causesModified).toBe(1);
    expect(diff.causes[0]?.changes[0]?.field).toBe('Cause');
  });

  it('diffs node > deviation > cause > scenario sub-rows with refs, per-consequence deltas, risk per scenario, and legacy fallback', () => {
    const matrixEntry = rec({ id: 'setup:matrix', kind: 'setup', detail: JSON.stringify(sampleMatrix()) });
    const base = [
      matrixEntry,
      ...subrowRecords().map((r) =>
        r.id === 's1b'
          ? { ...r, values: { 'risk.before.l': 'l3', 'risk.before.s.safety': 's3' } }
          : r,
      ),
    ];
    // Current: reword c1, remove s1c, add s1d under c1, lower risk on s1b, leave c2/c3(blank)/l1(legacy) intact.
    const curr = [
      matrixEntry,
      ...subrowRecords()
        .filter((r) => r.id !== 's1c' && r.id !== 'k4')
        .map((r) => {
          if (r.id === 'c1') return { ...r, text: 'LT-101 level transmitter reads low' };
          if (r.id === 's1b') return { ...r, values: { 'risk.before.l': 'l1', 'risk.before.s.safety': 's3' } };
          return r;
        }),
      entry('s1d', 'scenario', { parent: 'c1', detail: 'Compressor trip on high level', position: 3 }),
    ];

    const diff = diffStudies(base, curr, { today: '2026-06-15' });
    // c1 reworded once (reported on first matched consequence s1a), s1c removed, s1d added; blank c3 ignored.
    expect(diff.summary.causesAdded).toBe(1);
    expect(diff.summary.causesRemoved).toBe(1);
    expect(diff.summary.causesModified).toBe(1);
    // Every cause delta has non-empty cause wording read from the cause record (never empty scenario.text).
    for (const c of diff.causes) {
      expect((c.currentCause ?? c.baselineCause ?? '').length).toBeGreaterThan(0);
    }
    const added = diff.causes.find((c) => c.status === 'added');
    const removed = diff.causes.find((c) => c.status === 'removed');
    const modified = diff.causes.find((c) => c.status === 'modified');
    expect(added?.currentRef).toBe('1.1.1c');
    expect(added?.currentCause).toBe('LT-101 level transmitter reads low');
    expect(added?.currentConsequence).toBe('Compressor trip on high level');
    expect(removed?.baselineRef).toBe('1.1.1c');
    expect(removed?.baselineCause).toBe('Level transmitter reads low');
    expect(removed?.baselineConsequence).toBe('Liquid carry-over to compressor');
    expect(modified?.currentRef).toBe('1.1.1a');
    expect(modified?.changes).toEqual([
      { field: 'Cause', before: 'Level transmitter reads low', after: 'LT-101 level transmitter reads low' },
    ]);
    // Risk change reported per scenario (s1b = 1.1.1b) with cause wording + consequence.
    expect(diff.riskChanges).toHaveLength(1);
    expect(diff.riskChanges[0]?.causeId).toBe('s1b');
    expect(diff.riskChanges[0]?.ref).toBe('1.1.1b');
    expect(diff.riskChanges[0]?.causeText).toBe('LT-101 level transmitter reads low');
    expect(diff.riskChanges[0]?.consequence).toBe('Relief valve lifts to flare');
    expect(diff.riskChanges[0]?.direction).toBe('decreased');
    // Recommendation r1 was linked to s1c -> now has no current link, still matched as unchanged rec; nodeNames from locate() works for sub-rows.
    expect(diff.recommendations.find((r) => r.currentId === 'r1')?.nodeNames).toEqual([]);
    // Legacy l1 under d2 matched cleanly with no spurious delta.
    expect(diff.causes.some((c) => c.baselineId === 'l1' || c.currentId === 'l1')).toBe(false);
  });
});

describe('parseMocList (CSV, TSV, XLSX) & setup:revalidation persistence', () => {
  it('parses CSV with quoted values and auto-detects standard MOC columns', () => {
    const csv = [
      'MOC Number,Title,Date,Affected Nodes/Equipment,Status,Summary,Reviewer',
      'MOC-2023-101,"Replace seal on P-101A, dual mechanical",2023-04-12,"Node 1, P-101A",Closed,"Reduced leak likelihood",M. Chen',
      'MOC-2024-205,Upgrade DCS alarm shelving,05/20/2024,All Units,Approved,"Alarm rationalization per ISA-18.2",S. Gupta',
    ].join('\n');

    const res = parseMocList(csv, 'unit-mocs.csv');
    expect(res.warnings).toEqual([]);
    expect(res.items).toHaveLength(2);
    expect(res.detectedColumns.mocNumber).toBe('MOC Number');
    expect(res.detectedColumns.affectedNodes).toBe('Affected Nodes/Equipment');
    expect(res.items[0]?.title).toBe('Replace seal on P-101A, dual mechanical');
    expect(res.items[0]?.date).toBe('2023-04-12');
    expect(res.items[1]?.date).toBe('2024-05-20');
    expect(res.items[1]?.reviewer).toBe('S. Gupta');
  });

  it('parses TSV with alternate column header names', () => {
    const tsv = [
      'Change ID\tDescription\tImplemented Date\tEquipment\tState\tPHA Impact\tApprover',
      'CHG-88\tInstall check valve CV-301\t2024-09-01\tLine 3-P-100\tImplemented\tPrevents reverse flow\tR. Diaz',
    ].join('\n');

    const res = parseMocList(tsv, 'mocs.tsv');
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.mocNumber).toBe('CHG-88');
    expect(res.items[0]?.title).toBe('Install check valve CV-301');
    expect(res.items[0]?.affectedNodes).toBe('Line 3-P-100');
    expect(res.items[0]?.summary).toBe('Prevents reverse flow');
    expect(res.items[0]?.reviewer).toBe('R. Diaz');
  });

  it('parses .xlsx workbook with fflate unzipSync, sharedStrings, inlineStr, and Excel serial dates', () => {
    const xlsxBytes = buildSampleXlsx();
    const res = parseMocList(xlsxBytes, 'moc-register.xlsx');

    expect(res.warnings).toEqual([]);
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({
      mocNumber: 'MOC-2024-001',
      title: 'Install high-level trip & alarm on V-101',
      date: '2024-02-01',
      affectedNodes: 'Node 1 / V-101',
      status: 'Implemented',
      summary: 'Adds SIL-2 LSHH-101 interlock',
      reviewer: 'J. Rivera',
    });
    expect(res.items[1]).toMatchObject({
      mocNumber: 'MOC-2025-014',
      title: 'Bypass line upgrade on P-202',
      date: '2025-06-15',
      status: 'Open',
      reviewer: 'A. Patel',
    });
  });

  it('persists and round-trips setup:revalidation data and merges imported MOCs cleanly', () => {
    let data = createDefaultRevalidationData();
    data = updateRevalidationMeta(data, {
      baselineLabel: '2021 PHA',
      facilitator: 'L. Park',
    });
    const m1 = newMocItem({ id: 'm1', mocNumber: 'MOC-1', title: 'Initial title', linkedNodeIds: ['n1'] });
    data = addMoc(data, m1);
    data = setMocNodeLink(data, 'm1', 'n2', true);
    data = updateMoc(data, 'm1', { status: 'Approved' });

    const merged = mergeImportedMocs(data, [
      newMocItem({ mocNumber: 'MOC-1', title: 'Updated title from ERP', status: 'Closed' }),
      newMocItem({ mocNumber: 'MOC-2', title: 'New MOC from ERP', status: 'Open' }),
    ]);
    expect(merged.updated).toBe(1);
    expect(merged.added).toBe(1);
    expect(merged.data.mocs).toHaveLength(2);
    expect(merged.data.mocs[0]?.id).toBe('m1');
    expect(merged.data.mocs[0]?.linkedNodeIds).toEqual(['n1', 'n2']);
    expect(merged.data.mocs[0]?.title).toBe('Updated title from ERP');

    const json = serializeRevalidationData(merged.data);
    const parsed = parseRevalidationData(json);
    expect(parsed.meta.baselineLabel).toBe('2021 PHA');
    expect(parsed.mocs).toHaveLength(2);

    const entries: Entries = new Map([
      [REVALIDATION_ID, rec({ id: REVALIDATION_ID, kind: 'setup', detail: json })],
    ]);
    expect(revalidationOf(entries).mocs).toHaveLength(2);

    const afterRemove = removeMoc(parsed, 'm1');
    expect(afterRemove.mocs).toHaveLength(1);
  });
});

describe('Extra Report Attachments & formatAttachmentsForReport', () => {
  it('parses uploaded files, manages ordering/toggling, persists in setup:attachments, and formats report tables', () => {
    const chemCsv = [
      'Chemical,CAS Number,Max Inventory (lb),Hazard',
      'Anhydrous Ammonia,7664-41-7,15000,Toxic / Flammable',
      'Caustic Soda 50%,1310-73-2,8000,Corrosive',
    ].join('\n');

    const chemAtt = parseAttachmentFile(chemCsv, 'chemical_inventory_list.csv');
    expect(chemAtt.category).toBe('chemical-inventory');
    expect(chemAtt.format).toBe('csv');
    expect(chemAtt.headers).toEqual(['Chemical', 'CAS Number', 'Max Inventory (lb)', 'Hazard']);
    expect(chemAtt.rows).toHaveLength(2);

    const procAtt = newReportAttachment({
      title: 'Process Description',
      category: 'process-description',
      format: 'markdown',
      content: 'Unit 400 receives liquid feed at 45 psig and 120 °F.',
    });

    const excludedAtt = newReportAttachment({
      title: 'Internal Draft Notes',
      category: 'custom',
      format: 'text',
      content: 'Should not appear when excluded.',
      includeInReport: false,
    });

    let data = createDefaultAttachmentsData();
    data = addAttachment(data, chemAtt);
    data = addAttachment(data, procAtt);
    data = addAttachment(data, excludedAtt);

    // Reorder: move Process Description to index 0
    data = reorderAttachment(data, procAtt.id, 0);
    expect(data.attachments[0]?.id).toBe(procAtt.id);

    // Round-trip through setup:attachments
    const json = serializeAttachmentsData(data);
    const entries: Entries = new Map([
      [ATTACHMENTS_ID, rec({ id: ATTACHMENTS_ID, kind: 'setup', detail: json })],
    ]);
    const loaded = attachmentsOf(entries);
    expect(loaded.attachments).toHaveLength(3);
    expect(parseAttachmentsData(json).attachments[1]?.id).toBe(chemAtt.id);

    // Format for report (only included attachments)
    const formatted = formatAttachmentsForReport(loaded);
    expect(formatted.sections).toHaveLength(2);
    expect(formatted.sections[0]?.appendixLabel).toBe('Appendix A');
    expect(formatted.sections[0]?.title).toBe('Process Description');
    expect(formatted.sections[0]?.rawMarkdown).toContain('Unit 400');

    expect(formatted.sections[1]?.appendixLabel).toBe('Appendix B');
    expect(formatted.sections[1]?.table?.headers).toEqual(['Chemical', 'CAS Number', 'Max Inventory (lb)', 'Hazard']);
    expect(formatted.sections[1]?.table?.rows[0]?.[0]).toBe('Anhydrous Ammonia');
    expect(formatted.markdown).toContain('## Appendix A: Process Description');
    expect(formatted.markdown).toContain('| Anhydrous Ammonia | 7664-41-7 | 15000 | Toxic / Flammable |');
    expect(formatted.markdown).not.toContain('Internal Draft Notes');

    // Toggle and remove
    const toggled = toggleAttachmentInReport(loaded, excludedAtt.id, true);
    expect(formatAttachmentsForReport(toggled).sections).toHaveLength(3);
    expect(removeAttachment(toggled, chemAtt.id).attachments).toHaveLength(2);
  });
});

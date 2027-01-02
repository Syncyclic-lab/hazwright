import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, test } from 'vitest';
import {
  applyBowtieEdit,
  BOWTIES_ID,
  bowtiesOf,
  createBlankDiagram,
  EMPTY_BOWTIES,
  fitView,
  inferBarrierType,
  layoutBowtie,
  renderBowtieSvg,
  type BowtieData,
  type BowtieDiagram,
  type Box,
} from './bowtie';
import { bowtieFromRow } from './bowtie-row';
import { KEY, LOPA_ID, type LopaSetup } from '../study/lopa';
import { buildIndex, toEntries, type Entry } from '../study/model';
import { likelihoodKey, MATRIX_ID, severityKey, type Matrix } from '../study/risk';
import { subrowStudy } from '../study/walk-fixture';

/** What the user types in the New bowtie box. Never the node or the deviation. */
const NAMED = { topEvent: 'Loss of containment', hazard: 'Light hydrocarbon' };

let seq = 0;
const entry = (kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id: `${kind}-${++seq}`,
  kind,
  parent: null,
  item: null,
  position: seq,
  text: '',
  detail: '',
  values: {},
  ...more,
});

function boxesOverlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function assertStrictXml(svg: string): Document {
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (level, msg) => {
      errors.push(`[${level}] ${msg}`);
    },
  }).parseFromString(svg, 'application/xml') as unknown as Document;
  expect(errors, `SVG XML parse errors:\n${svg.slice(0, 600)}`).toEqual([]);
  return doc;
}

const SAMPLE_MATRIX: Matrix = {
  severities: [
    { id: 's1', code: '1', name: 'Minor', description: '', byCategory: {}, perYear: null },
    { id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null },
  ],
  likelihoods: [
    { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 1e-4 },
    { id: 'l3', code: 'C', name: 'Possible', description: '', byCategory: {}, perYear: 1e-2 },
  ],
  risks: [
    { id: 'r1', name: 'Low', color: '#22c55e', action: '' },
    { id: 'r3', name: 'High', color: '#dc2626', action: '' },
  ],
  categories: [{ id: 'safety', name: 'Safety' }],
  stages: [{ id: 'before', name: 'Initial' }],
  cells: [
    ['r1', 'r1'],
    ['r1', 'r3'],
  ],
  severityOnRows: false,
  locked: false,
};

const SAMPLE_LOPA_SETUP: LopaSetup = {
  events: [],
  layers: [],
  modifiers: [],
  checks: [{ id: 'ind', name: 'Independent' }],
  requireChecks: true,
  showModifiers: true,
  numbers: 'probability', looks: 'power',
  names: { modifiers: 'Conditional modifiers', layers: 'Protection layers' },
  targets: { s4: 1e-5 },
  columns: [],
};

describe('bowtiesOf storage reader', () => {
  test('returns empty data when setup:bowties is absent or malformed', () => {
    expect(bowtiesOf(new Map())).toEqual(EMPTY_BOWTIES);
    const bad = toEntries([entry('setup', { id: BOWTIES_ID, detail: '{not json' })]);
    expect(bowtiesOf(bad)).toEqual(EMPTY_BOWTIES);
  });

  test('reads and caches valid JSON-serializable BowtieData from setup:bowties', () => {
    const diagram = createBlankDiagram('Compressor Overpressure', 'bt-1');
    const payload: BowtieData = { diagrams: [diagram] };
    const entries = toEntries([entry('setup', { id: BOWTIES_ID, detail: JSON.stringify(payload) })]);
    const read = bowtiesOf(entries);
    expect(read).toEqual(payload);
    expect(bowtiesOf(entries)).toBe(read); // cached by WeakMap
  });
});

describe('applyBowtieEdit pure reducer', () => {
  test('creates, renames, sets hazard/topEvent, and deletes diagrams immutably', () => {
    const s0: BowtieData = { diagrams: [] };
    const s1 = applyBowtieEdit(s0, { change: 'createDiagram', id: 'd1', name: 'Reactor Runaway' });
    expect(s0.diagrams).toHaveLength(0);
    expect(s1.diagrams).toHaveLength(1);
    expect(s1.diagrams[0].name).toBe('Reactor Runaway');

    const s2 = applyBowtieEdit(s1, { change: 'renameDiagram', diagramId: 'd1', name: 'Reactor Exotherm' });
    expect(s2.diagrams[0].name).toBe('Reactor Exotherm');

    const s3 = applyBowtieEdit(s2, {
      change: 'setHazard',
      diagramId: 'd1',
      title: 'Exothermic Polymerization',
      description: '200 bar reactor inventory',
    });
    expect(s3.diagrams[0].hazard).toEqual({
      title: 'Exothermic Polymerization',
      description: '200 bar reactor inventory',
    });

    const s4 = applyBowtieEdit(s3, {
      change: 'setTopEvent',
      diagramId: 'd1',
      title: 'Loss of Thermal Control',
      description: 'Temperature exceeds 220°C',
    });
    expect(s4.diagrams[0].topEvent).toEqual({
      title: 'Loss of Thermal Control',
      description: 'Temperature exceeds 220°C',
    });

    const s5 = applyBowtieEdit(s4, { change: 'deleteDiagram', diagramId: 'd1' });
    expect(s5.diagrams).toHaveLength(0);
  });

  test('adds, updates, reorders, and removes threats and consequences', () => {
    let state = applyBowtieEdit(EMPTY_BOWTIES, { change: 'createDiagram', id: 'd1', name: 'Test' });
    state = applyBowtieEdit(state, { change: 'addThreat', diagramId: 'd1', threat: { id: 't1', title: 'Cooling loss' } });
    state = applyBowtieEdit(state, { change: 'addThreat', diagramId: 'd1', threat: { id: 't2', title: 'Overcharge' } });
    state = applyBowtieEdit(state, {
      change: 'updateThreat',
      diagramId: 'd1',
      threatId: 't1',
      patch: { frequency: '0.1 /yr' },
    });
    expect(state.diagrams[0].threats.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(state.diagrams[0].threats[0].frequency).toBe('0.1 /yr');

    state = applyBowtieEdit(state, { change: 'reorderThreat', diagramId: 'd1', threatId: 't2', by: -1 });
    expect(state.diagrams[0].threats.map((t) => t.id)).toEqual(['t2', 't1']);

    state = applyBowtieEdit(state, { change: 'removeThreat', diagramId: 'd1', threatId: 't2' });
    expect(state.diagrams[0].threats.map((t) => t.id)).toEqual(['t1']);

    state = applyBowtieEdit(state, {
      change: 'addConsequence',
      diagramId: 'd1',
      consequence: { id: 'c1', title: 'Vessel rupture', severity: '4 Major', riskColor: '#dc2626' },
    });
    state = applyBowtieEdit(state, {
      change: 'addConsequence',
      diagramId: 'd1',
      consequence: { id: 'c2', title: 'Toxic cloud' },
    });
    state = applyBowtieEdit(state, {
      change: 'updateConsequence',
      diagramId: 'd1',
      consequenceId: 'c2',
      patch: { severity: '3 Serious' },
    });
    state = applyBowtieEdit(state, { change: 'reorderConsequence', diagramId: 'd1', consequenceId: 'c1', by: 1 });
    expect(state.diagrams[0].consequences.map((c) => c.id)).toEqual(['c2', 'c1']);
    expect(state.diagrams[0].consequences[0].severity).toBe('3 Serious');

    state = applyBowtieEdit(state, { change: 'removeConsequence', diagramId: 'd1', consequenceId: 'c2' });
    expect(state.diagrams[0].consequences.map((c) => c.id)).toEqual(['c1']);
  });

  test('manages preventive & mitigative barriers, degradation factors, and controls', () => {
    let state = applyBowtieEdit(EMPTY_BOWTIES, { change: 'createDiagram', id: 'd1', name: 'Test' });
    state = applyBowtieEdit(state, { change: 'addThreat', diagramId: 'd1', threat: { id: 't1', title: 'Blocked outlet' } });
    state = applyBowtieEdit(state, {
      change: 'addConsequence',
      diagramId: 'd1',
      consequence: { id: 'c1', title: 'Pool fire' },
    });

    // Preventive barriers
    state = applyBowtieEdit(state, {
      change: 'addBarrier',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrier: { id: 'b1', title: 'PAH-101', barrierType: 'alarm', effectiveness: 'effective', pfd: '0.1', owner: 'Ops' },
    });
    state = applyBowtieEdit(state, {
      change: 'addBarrier',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrier: { id: 'b2', title: 'SIS-101 Trip', barrierType: 'sis', effectiveness: 'degraded', pfd: '0.01', owner: 'I&C' },
    });
    state = applyBowtieEdit(state, {
      change: 'reorderBarrier',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      by: -1,
    });
    expect(state.diagrams[0].threats[0].barriers.map((b) => b.id)).toEqual(['b2', 'b1']);

    // Update barrier & add degradation factor + controls
    state = applyBowtieEdit(state, {
      change: 'updateBarrier',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      patch: { effectiveness: 'failed' },
    });
    state = applyBowtieEdit(state, {
      change: 'addDegradationFactor',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      id: 'df1',
      factor: 'Bypassed during maintenance',
    });
    state = applyBowtieEdit(state, {
      change: 'updateDegradationFactor',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      factorId: 'df1',
      factor: 'Bypassed without permit',
    });
    state = applyBowtieEdit(state, {
      change: 'addDegradationControl',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      factorId: 'df1',
      control: 'MOC & bypass log audit',
    });
    state = applyBowtieEdit(state, {
      change: 'updateDegradationControl',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      factorId: 'df1',
      controlIndex: 0,
      control: 'Daily bypass register review',
    });
    expect(state.diagrams[0].threats[0].barriers[0].effectiveness).toBe('failed');
    expect(state.diagrams[0].threats[0].barriers[0].degradationFactors).toEqual([
      { id: 'df1', factor: 'Bypassed without permit', controls: ['Daily bypass register review'] },
    ]);

    state = applyBowtieEdit(state, {
      change: 'removeDegradationControl',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      factorId: 'df1',
      controlIndex: 0,
    });
    expect(state.diagrams[0].threats[0].barriers[0].degradationFactors[0].controls).toEqual([]);

    state = applyBowtieEdit(state, {
      change: 'removeDegradationFactor',
      diagramId: 'd1',
      side: 'preventive',
      branchId: 't1',
      barrierId: 'b2',
      factorId: 'df1',
    });
    expect(state.diagrams[0].threats[0].barriers[0].degradationFactors).toEqual([]);

    // Mitigative barrier
    state = applyBowtieEdit(state, {
      change: 'addBarrier',
      diagramId: 'd1',
      side: 'mitigative',
      branchId: 'c1',
      barrier: { id: 'm1', title: 'Deluge system' },
    });
    expect(state.diagrams[0].consequences[0].barriers[0].barrierType).toBe('mitigation');

    state = applyBowtieEdit(state, {
      change: 'removeBarrier',
      diagramId: 'd1',
      side: 'mitigative',
      branchId: 'c1',
      barrierId: 'm1',
    });
    expect(state.diagrams[0].consequences[0].barriers).toHaveLength(0);
  });
});

describe('HAZOP & LOPA auto-generators', () => {
  test('inferBarrierType categorizes safeguards accurately', () => {
    expect(inferBarrierType('SIS-101 high pressure trip')).toBe('sis');
    expect(inferBarrierType('High level alarm LAH-202')).toBe('alarm');
    expect(inferBarrierType('Operator SOP checklist')).toBe('procedural');
    expect(inferBarrierType('PSV-100 relief valve')).toBe('passive');
    expect(inferBarrierType('Firewater deluge system')).toBe('mitigation');
    expect(inferBarrierType('Check valve CV-01')).toBe('engineered');
  });

  test('bowtieFromRow populates hazard, topEvent, threat, barriers, and rated consequence', () => {
    const matrixEntry = entry('setup', { id: MATRIX_ID, detail: JSON.stringify(SAMPLE_MATRIX) });
    const node = entry('node', { id: 'n1', text: 'Separator V-101', detail: 'High-pressure hydrocarbon gas' });
    const dev = entry('deviation', { id: 'dev1', parent: 'n1', text: 'High pressure' });
    const scen = entry('scenario', {
      id: 'sc1',
      parent: 'dev1',
      text: 'Downstream block valve closed inadvertently',
      detail: 'Overpressure and flange leak with fire',
      values: {
        [likelihoodKey('before')]: 'l3',
        [severityKey('before', 'safety')]: 's4',
      },
    });
    const sg1 = entry('safeguard', { id: 'sg1', text: 'High pressure alarm PAH-101' });
    const sg2 = entry('safeguard', { id: 'sg2', text: 'PSV-101 relief to flare' });
    const link1 = entry('link', { parent: 'sc1', item: 'sg1' });
    const link2 = entry('link', { parent: 'sc1', item: 'sg2' });

    const entries = toEntries([matrixEntry, node, dev, scen, sg1, sg2, link1, link2]);
    const index = buildIndex(entries);

    const bt = bowtieFromRow(entries, index, { kind: 'scenario', id: 'sc1' }, NAMED);
    expect(bt).not.toBeNull();
    expect(bt!.hazard).toEqual({ title: NAMED.hazard, description: 'High-pressure hydrocarbon gas' });
    expect(bt!.topEvent.title).toBe(NAMED.topEvent);
    expect(bt!.linkedNodeId).toBe('n1');
    expect(bt!.linkedScenarioId).toBe('sc1');
    expect(bt!.threats).toHaveLength(1);
    expect(bt!.threats[0].title).toBe('Downstream block valve closed inadvertently');
    expect(bt!.threats[0].barriers).toHaveLength(2);
    expect(bt!.threats[0].barriers[0]).toMatchObject({
      title: 'High pressure alarm PAH-101',
      barrierType: 'alarm',
      linkedSafeguardId: 'sg1',
    });
    expect(bt!.threats[0].barriers[1]).toMatchObject({
      title: 'PSV-101 relief to flare',
      barrierType: 'passive',
      linkedSafeguardId: 'sg2',
    });
    expect(bt!.consequences).toHaveLength(1);
    expect(bt!.consequences[0]).toMatchObject({
      title: 'Overpressure and flange leak with fire',
      severity: '4 Major',
      riskColor: '#dc2626',
    });

    expect(bowtieFromRow(entries, index, { kind: 'scenario', id: 'missing' }, NAMED)).toBeNull();
    expect(bowtieFromRow(entries, index, { kind: 'scenario', id: 'n1' }, NAMED)).toBeNull();
  });

  test('bowtieFromRow and bowtieFromRow of a LOPA sheet read cause wording from parent cause record and legacy fallback', () => {
    const lopaSheet = entry('lopa', {
      id: 'lopa-sub',
      text: '',
      detail: '',
      values: { [KEY.from]: 's1b' },
    });
    const entries = subrowStudy([lopaSheet]);
    const index = buildIndex(entries);

    // Sub-row s1b under cause c1 (s1b.text is ''): threat title must come from c1.text, consequence from s1b.detail.
    const btSub = bowtieFromRow(entries, index, { kind: 'scenario', id: 's1b' }, NAMED);
    expect(btSub).not.toBeNull();
    expect(btSub!.hazard.title).toBe(NAMED.hazard);
    expect(btSub!.topEvent.title).toBe(NAMED.topEvent);
    expect(btSub!.linkedNodeId).toBe('n1');
    expect(btSub!.linkedScenarioId).toBe('s1b');
    expect(btSub!.threats[0].title).toBe('Level transmitter reads low');
    expect(btSub!.consequences[0].title).toBe('Relief valve lifts to flare');
    expect(btSub!.threats[0].barriers.map((b) => b.title)).toEqual(['High-high level trip']);

    // LOPA sheet pointing to sub-row s1b without its own event/detail falls back to cause wording and consequence.
    const btLopa = bowtieFromRow(entries, index, { kind: 'lopa', id: 'lopa-sub' }, NAMED);
    expect(btLopa).not.toBeNull();
    expect(btLopa!.hazard.title).toBe(NAMED.hazard);
    expect(btLopa!.topEvent.title).toBe(NAMED.topEvent);
    expect(btLopa!.linkedScenarioId).toBe('s1b');
    expect(btLopa!.threats[0].title).toBe('Level transmitter reads low');
    expect(btLopa!.consequences[0].title).toBe('Relief valve lifts to flare');

    // Legacy scenario directly under d2 still works.
    const btLegacy = bowtieFromRow(entries, index, { kind: 'scenario', id: 'l1' }, NAMED);
    expect(btLegacy).not.toBeNull();
    expect(btLegacy!.topEvent.title).toBe(NAMED.topEvent);
    expect(btLegacy!.threats[0].title).toBe('Legacy cause wording');
    expect(btLegacy!.consequences[0].title).toBe('Legacy consequence');
  });

  test('bowtieFromRow of a LOPA sheet maps initiating event, frequency, IPLs with PFD/effectiveness, and severity', () => {
    const matrixEntry = entry('setup', { id: MATRIX_ID, detail: JSON.stringify(SAMPLE_MATRIX) });
    const lopaSetupEntry = entry('setup', { id: LOPA_ID, detail: JSON.stringify(SAMPLE_LOPA_SETUP) });
    const node = entry('node', { id: 'n1', text: 'Tank T-200', detail: 'Flammable liquid storage' });
    const dev = entry('deviation', { id: 'dev1', parent: 'n1', text: 'High level' });
    const scen = entry('scenario', { id: 'sc1', parent: 'dev1', text: 'Transfer pump fails to stop', detail: 'Tank overflow' });

    const sheet = entry('lopa', {
      id: 'lopa1',
      text: 'Tank T-200 Overflow',
      detail: 'Major flammable pool fire',
      values: {
        [KEY.from]: 'sc1',
        [KEY.event]: 'BPCS level loop fails low',
        [KEY.frequency]: '0.1',
        [KEY.severity]: 's4',
      },
    });
    const layer1 = entry('layer', {
      id: 'lay1',
      parent: 'lopa1',
      text: 'SIS-200 High-High Level Trip',
      values: { [KEY.pfd]: '0.01', [KEY.check('ind')]: 'true', [KEY.from]: 'sg-sis' },
    });
    const layer2 = entry('layer', {
      id: 'lay2',
      parent: 'lopa1',
      text: 'Operator alarm response',
      values: { [KEY.pfd]: '0.1' }, // missing 'ind' check -> degraded
    });
    const layer3 = entry('layer', {
      id: 'lay3',
      parent: 'lopa1',
      text: 'Bund wall',
      values: {}, // no PFD -> unassessed
    });

    const entries = toEntries([matrixEntry, lopaSetupEntry, node, dev, scen, sheet, layer1, layer2, layer3]);
    const index = buildIndex(entries);

    const bt = bowtieFromRow(entries, index, { kind: 'lopa', id: 'lopa1' }, NAMED);
    expect(bt).not.toBeNull();
    expect(bt!.linkedLopaId).toBe('lopa1');
    expect(bt!.linkedNodeId).toBe('n1');
    expect(bt!.linkedScenarioId).toBe('sc1');
    expect(bt!.hazard.title).toBe(NAMED.hazard);
    expect(bt!.topEvent.title).toBe(NAMED.topEvent);
    expect(bt!.threats[0].title).toBe('BPCS level loop fails low');
    expect(bt!.threats[0].frequency).toBe('0.1');
    expect(bt!.threats[0].barriers.map((b) => ({ title: b.title, pfd: b.pfd, eff: b.effectiveness, type: b.barrierType }))).toEqual([
      { title: 'SIS-200 High-High Level Trip', pfd: '0.01', eff: 'effective', type: 'sis' },
      { title: 'Operator alarm response', pfd: '0.1', eff: 'degraded', type: 'alarm' },
      { title: 'Bund wall', pfd: undefined, eff: 'unassessed', type: 'passive' },
    ]);
    expect(bt!.consequences[0].severity).toBe('4 Major');
    expect(bt!.consequences[0].riskColor).toBe('#dc2626');

    expect(bowtieFromRow(entries, index, { kind: 'lopa', id: 'missing' }, NAMED)).toBeNull();
  });
});

describe('layoutBowtie deterministic non-overlap geometry', () => {
  function collectAllBoxes(diagram: BowtieDiagram): { label: string; box: Box }[] {
    const layout = layoutBowtie(diagram);
    const boxes: { label: string; box: Box }[] = [
      { label: 'hazard', box: layout.hazard },
      { label: 'topEvent', box: layout.topEvent },
    ];
    for (const t of layout.threats) {
      boxes.push({ label: `threat:${t.id}`, box: t });
      for (const b of t.barriers) boxes.push({ label: `prev:${b.id}`, box: b });
    }
    for (const c of layout.consequences) {
      boxes.push({ label: `conseq:${c.id}`, box: c });
      for (const b of c.barriers) boxes.push({ label: `mit:${b.id}`, box: b });
    }
    return boxes;
  }

  test('handles empty diagram cleanly without overlap', () => {
    const diagram = createBlankDiagram('Empty');
    const layout = layoutBowtie(diagram);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
    expect(boxesOverlap(layout.hazard, layout.topEvent)).toBe(false);
    expect(layout.hazard.y + layout.hazard.height).toBeLessThan(layout.topEvent.y);
  });

  test('guarantees zero pairwise overlap on large asymmetric Bowtie diagrams', () => {
    const diagram: BowtieDiagram = {
      id: 'complex',
      name: 'Complex Asymmetric Bowtie',
      hazard: { title: 'Pressurized Sour Gas Pipeline', description: 'H2S + CH4 at 90 bar' },
      topEvent: { title: 'Loss of Primary Containment', description: 'Pipeline breach' },
      threats: [0, 3, 1, 4, 2].map((barrierCount, ti) => ({
        id: `t-${ti}`,
        title: `Threat branch #${ti + 1} with a moderately long engineering description`,
        frequency: '1e-2 /yr',
        barriers: Array.from({ length: barrierCount }, (_, bi) => ({
          id: `pb-${ti}-${bi}`,
          title: `Preventive Barrier ${ti + 1}.${bi + 1}`,
          barrierType: 'sis' as const,
          effectiveness: 'effective' as const,
          pfd: '0.01',
          owner: 'Process Safety',
          degradationFactors: bi === 0 ? [{ id: `df-${ti}`, factor: 'Corrosion', controls: ['UT inspection'] }] : [],
        })),
      })),
      consequences: [2, 0, 3, 1].map((barrierCount, ci) => ({
        id: `c-${ci}`,
        title: `Consequence branch #${ci + 1}`,
        severity: '4 Major',
        riskColor: '#dc2626',
        barriers: Array.from({ length: barrierCount }, (_, bi) => ({
          id: `mb-${ci}-${bi}`,
          title: `Mitigative Barrier ${ci + 1}.${bi + 1}`,
          barrierType: 'mitigation' as const,
          effectiveness: 'degraded' as const,
          owner: 'Emergency Response',
          degradationFactors: [],
        })),
      })),
    };

    const layout = layoutBowtie(diagram);
    const boxes = collectAllBoxes(diagram);

    // Every box is inside canvas bounds
    for (const { label, box } of boxes) {
      expect(box.x, `${label} x`).toBeGreaterThanOrEqual(0);
      expect(box.y, `${label} y`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${label} right`).toBeLessThanOrEqual(layout.width);
      expect(box.y + box.height, `${label} bottom`).toBeLessThanOrEqual(layout.height);
    }

    // Strict pairwise non-overlap
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(
          boxesOverlap(boxes[i].box, boxes[j].box),
          `Overlap between ${boxes[i].label} and ${boxes[j].label}`,
        ).toBe(false);
      }
    }

    // Spatial invariants
    for (const t of layout.threats) {
      expect(t.x + t.width).toBeLessThan(layout.topEvent.x);
      expect(t.y).toBeGreaterThan(layout.hazard.y + layout.hazard.height);
    }
    for (const c of layout.consequences) {
      expect(c.x).toBeGreaterThan(layout.topEvent.x + layout.topEvent.width);
      expect(c.y).toBeGreaterThan(layout.hazard.y + layout.hazard.height);
    }

    // Deterministic output
    expect(layoutBowtie(diagram)).toEqual(layout);
  });
});

describe('renderBowtieSvg standalone SVG export', () => {
  test('produces strictly well-formed XML with escaped special characters and key elements', () => {
    const diagram: BowtieDiagram = {
      id: 'svg-1',
      name: 'Reactor R-101 <Overpressure> & "Runaway"',
      hazard: { title: 'H2 & Cl2 @ P > 15 bar', description: 'Reactive gas' },
      topEvent: { title: 'Loss of Containment <LOPC>', description: '' },
      threats: [
        {
          id: 't1',
          title: 'Cooling water < 50% & valve stuck',
          frequency: '1e-1 /yr',
          barriers: [
            {
              id: 'b1',
              title: 'SIS Trip "TAHH-101" & Alarm',
              barrierType: 'sis',
              effectiveness: 'degraded',
              pfd: '0.01',
              owner: "Ops & I'C",
              degradationFactors: [{ id: 'df1', factor: 'Fouling', controls: ['Quarterly proof test'] }],
            },
          ],
        },
      ],
      consequences: [
        {
          id: 'c1',
          title: 'Toxic release & blast > 0.3 bar',
          severity: '5 Catastrophic',
          riskColor: '#b91c1c',
          barriers: [
            {
              id: 'm1',
              title: 'Water curtain & scrubber',
              barrierType: 'mitigation',
              effectiveness: 'effective',
              owner: 'Fire team',
              degradationFactors: [],
            },
          ],
        },
      ],
    };

    const svg = renderBowtieSvg(diagram);
    const doc = assertStrictXml(svg);
    expect(doc.documentElement.tagName).toBe('svg');
    expect(doc.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    expect(doc.documentElement.getAttribute('viewBox')).toMatch(/^0 0 \d+ \d+$/);
    expect(svg).toContain('bw-hazard-stripes');
    expect(svg).toContain('DF 1');
    expect(svg).toContain('Degraded');
    expect(svg).toContain('Effective');
    expect(svg).toContain('&amp;');
    expect(svg).toContain('&lt;');
  });
});

describe('fitView', () => {
  const inside = (size: { width: number; height: number }, w: number, h: number) => {
    const v = fitView(size, w, h);
    expect(v.x).toBeGreaterThanOrEqual(0);
    expect(v.y).toBeGreaterThanOrEqual(0);
    expect(v.x + size.width * v.scale).toBeLessThanOrEqual(w);
    expect(v.y + size.height * v.scale).toBeLessThanOrEqual(h);
    return v;
  };
  test('the whole diagram is in the window, in the middle, even when it is very large', () => {
    inside({ width: 1100, height: 404 }, 778, 560);
    expect(inside({ width: 9000, height: 3000 }, 778, 560).scale).toBeLessThan(0.25);
    expect(inside({ width: 300, height: 200 }, 1600, 900).scale).toBe(1.15);
  });
});

import { describe, expect, it } from 'vitest';
import { buildIndex, toEntries, type Entry, type RoomData } from '../study/model';
import {
  BLANK,
  activeRoomFieldId,
  applyLiveEdit,
  clampRoomScale,
  discussing,
  estimateScenarioWords,
  matchesRoomField,
  nextScreen,
  normalizeSelectedFieldId,
  parseLiveEdit,
  readRoomFontScale,
  readRoomLayout,
  readRoomSectionScales,
  readTheme,
  resolveRoomView,
} from './projector';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id,
  kind,
  parent: null,
  item: null,
  position: 0,
  text: id,
  detail: '',
  values: {},
  ...more,
});

const column = (id: string, name: string, type: string, hidden = false) => ({
  id,
  name,
  type,
  choices: [],
  width: 'normal',
  hidden,
  builtin: false,
});

const matrix = {
  severities: [{ id: 's1', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
  likelihoods: [{ id: 'l1', code: 'D', name: 'Likely', description: '', byCategory: {}, perYear: null }],
  risks: [{ id: 'high', name: 'High', color: '#fed7aa', action: '' }],
  categories: [{ id: 'people', name: 'People' }],
  stages: [{ id: 'before', name: 'Before safeguards' }],
  cells: [['high']],
  severityOnRows: false,
  locked: false,
};

const study = toEntries([
  entry('setup:matrix', 'setup', { detail: JSON.stringify(matrix) }),
  entry('setup:hazop', 'setup', {
    detail: JSON.stringify({
      columns: [
        column('cause', 'Initiating cause', 'text'),
        column('consequence', 'Effect', 'text', true),
        column('who', 'Owner', 'text'),
        column('safeguards', 'Safeguards', 'text'),
      ],
      nodeFields: [column('pid', 'P&ID', 'text')],
    }),
  }),
  entry('n', 'node', { text: 'Drum', detail: 'Hold liquid', values: { 'col.pid': '400-012' } }),
  entry('high', 'deviation', { parent: 'n', position: 0, text: 'High level' }),
  entry('low', 'deviation', { parent: 'n', position: 1, text: 'Low level' }),
  entry('a', 'scenario', {
    parent: 'high',
    position: 0,
    text: 'Valve shuts',
    detail: 'Overfill',
    values: { 'col.who': 'Sam', 'risk.before.l': 'l1', 'risk.before.s.people': 's1' },
  }),
  entry('b', 'scenario', { parent: 'high', position: 1, text: 'Pump stops' }),
  entry('trip', 'safeguard', { text: 'Level trip' }),
  entry('l', 'link', { parent: 'a', item: 'trip' }),
]);
const index = buildIndex(study);
const show = (scenario: string | null) =>
  discussing(study, index, 'Study', study.get('n')!, study.get('high')!, scenario);

describe('what the projector is told', () => {
  it('follows the team’s own columns, names and order, leaving out hidden ones', () => {
    const data = show('a');
    expect(data.fields.map((f) => [f.name, f.lines])).toEqual([
      ['Initiating cause', ['Valve shuts']],
      ['Before safeguards', ['4D High']],
      ['Owner', ['Sam']],
      ['Safeguards', ['Level trip']],
    ]);
    expect(data.fields[1]).toMatchObject({ color: '#fed7aa', ink: '#000000' });
    expect(data.nodeFields).toEqual([{ name: 'P&ID', value: '400-012' }]);
    expect([data.causeNumber, data.causeCount]).toEqual([1, 2]);
    expect(data.progress).toEqual({ done: 1, total: 2, words: '1 of 2 deviations done' });
    expect(data.matrixContext?.pins).toHaveLength(1);
    expect(data.matrixContext?.pins[0]).toMatchObject({ stageId: 'before', sevId: 's1', likId: 'l1', label: '4D High' });
  });

  it('shows the last cause when the scribe is in none, with empty boxes empty', () => {
    const data = show(null);
    expect(data.causeId).toBe('b');
    expect(data.fields.map((f) => f.lines)).toEqual([['Pump stops'], [], [], []]);
    expect(data.fields[1].color).toBe('#e0e0e0');
  });

  it('counts causes (not scenarios), reads cause wording from parent cause, and labels sub-row consequence (2 of 3)', async () => {
    const { subrowStudy } = await import('../study/walk-fixture');
    const sub = subrowStudy([
      entry('setup:matrix', 'setup', { detail: JSON.stringify(matrix) }),
      entry('setup:hazop', 'setup', {
        detail: JSON.stringify({
          columns: [
            column('cause', 'Cause', 'text'),
            column('consequence', 'Consequence', 'text'),
            column('safeguards', 'Safeguards', 'text'),
          ],
          nodeFields: [],
        }),
      }),
    ]);
    sub.get('s1b')!.values = { 'risk.before.l': 'l1', 'risk.before.s.people': 's1' };
    const idx = buildIndex(sub);
    const data = discussing(sub, idx, 'Study', sub.get('n1')!, sub.get('d1')!, 's1b');
    expect(data.causeNumber).toBe(1);
    expect(data.causeCount).toBe(3); // c1, c2, c3
    expect(data.causeId).toBe('s1b');
    expect(data.progress?.done).toBe(2); // d1 and d2
    expect(data.fields.find((f) => f.id === 'cause')?.lines).toEqual(['Level transmitter reads low']);
    expect(data.fields.find((f) => f.id === 'consequence')).toMatchObject({
      name: 'Consequence (2 of 3)',
      lines: ['Relief valve lifts to flare'],
    });
    expect(data.fields.find((f) => f.type === 'risk')?.lines).toEqual(['4D High']);
    expect(data.fields.find((f) => f.id === 'safeguards')?.lines).toEqual(['High-high level trip']);
    expect(data.allConsequences).toHaveLength(3);
  });

  it('updates sections live in place via parseLiveEdit and applyLiveEdit (A11)', () => {
    const base = show('a');
    const editCause = parseLiveEdit('a:text', 'Valve shuts completely', study);
    const updatedCause = applyLiveEdit({ ...base, liveEdit: editCause });
    expect(updatedCause.fields.find((f) => f.id === 'cause')?.lines).toEqual(['Valve shuts completely']);
    expect(updatedCause.fields.find((f) => f.id === 'cause')?.liveIndex).toBe(0);

    const editSg = parseLiveEdit('l:trip', 'Level trip LSHH-103', study);
    const updatedSg = applyLiveEdit({ ...base, liveEdit: editSg });
    expect(updatedSg.fields.find((f) => f.id === 'safeguards')?.lines).toEqual(['Level trip LSHH-103']);
    expect(updatedSg.fields.find((f) => f.id === 'safeguards')?.liveIndex).toBe(0);

    const addSg = parseLiveEdit('add:safeguard:a', 'Relief valve PSV-101', study);
    const appendedSg = applyLiveEdit({ ...base, liveEdit: addSg });
    expect(appendedSg.fields.find((f) => f.id === 'safeguards')?.lines).toEqual(['Level trip', 'Relief valve PSV-101']);
    expect(appendedSg.fields.find((f) => f.id === 'safeguards')?.liveIndex).toBe(1);
  });
});

describe('freeze', () => {
  const data = (cause: string) => ({ causeId: cause }) as RoomData;

  it('holds the picture while the scribe carries on, then catches up', () => {
    let screen = nextScreen(BLANK, { show: data('a') });
    screen = nextScreen(screen, 'freeze');
    screen = nextScreen(screen, { show: data('b') });
    screen = nextScreen(screen, { history: { columns: ['Cause'], deviations: [], lopa: [] } });
    expect(screen.held?.data?.causeId).toBe('a');
    expect(screen.held?.history.columns).toEqual([]);
    screen = nextScreen(screen, 'freeze');
    expect(screen.held).toBeNull();
    expect(screen.live.data?.causeId).toBe('b');
    expect(screen.live.history.columns).toEqual(['Cause']);
  });

  it('does nothing before the worksheet has sent anything', () => {
    expect(nextScreen(BLANK, 'freeze').held).toBeNull();
  });
});

describe('room display preferences (A14, A15b)', () => {
  it('reads theme, layout, global & section text scales safely', () => {
    expect([null, 'x', 'light', 'dark'].map(readTheme)).toEqual(['light', 'light', 'light', 'dark']);
    expect(readRoomLayout(null)).toBe('sheet');
    expect(readRoomLayout('split-pid')).toBe('split-pid');
    expect(readRoomLayout('split-matrix')).toBe('split-matrix');
    expect(readRoomLayout('spotlight')).toBe('spotlight');
    expect(readRoomLayout('bogus')).toBe('sheet');
    expect(clampRoomScale(3.5)).toBe(1.8);
    expect(clampRoomScale(0.1)).toBe(0.65);
    expect(readRoomFontScale('1.3')).toBe(1.3);
    expect(readRoomSectionScales(JSON.stringify({ safeguards: 0.85, bad: 'x' }))).toEqual({ safeguards: 0.85 });
    expect(estimateScenarioWords(show('a'))).toBeGreaterThanOrEqual(5);
  });
});

describe('Room View LOPA independence verdict', () => {
  it('shows Check independence instead of Meets target while a double-counted tag warning is open and restores Meets target once justified', () => {
    const matrix = {
      severities: [{ id: 's1', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
      likelihoods: [{ id: 'l1', code: 'C', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 }],
      risks: [{ id: 'high', name: 'High', color: '#fed7aa', action: '' }],
      categories: [{ id: 'people', name: 'People' }],
      stages: [{ id: 'before', name: 'Before safeguards' }],
      cells: [['high']],
      severityOnRows: false,
      locked: false,
    };
    const lopaSetup = {
      events: [],
      layers: [],
      modifiers: [],
      checks: [],
      requireChecks: false,
      showModifiers: false,
      numbers: 'probability',
      names: { modifiers: 'Modifiers', layers: 'Protection layers' },
      targets: { s1: 1e-4 },
      columns: [],
    };
    const mk = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
      id,
      kind,
      parent: null,
      item: null,
      position: 0,
      text: id,
      detail: '',
      values: {},
      ...more,
    });
    const node = mk('n1', 'node', { text: 'Feed drum' });
    const dev = mk('d1', 'deviation', { parent: 'n1', text: 'High pressure' });
    const scen = mk('c1', 'scenario', { parent: 'd1', text: 'Valve fails open', detail: 'Overpressure' });
    const sheet = mk('sh1', 'lopa', {
      text: 'Overpressure',
      values: { 'lopa.event': 'Control valve fails open', 'lopa.frequency': '0.1', 'lopa.severity': 's1' },
    });
    const lay1 = mk('l1', 'layer', { parent: 'sh1', position: 0, text: 'Primary PSV-101', values: { 'lopa.pfd': '0.01' } });
    const lay2 = mk('l2', 'layer', { parent: 'sh1', position: 1, text: 'Backup PSV-101', values: { 'lopa.pfd': '0.01' } });

    const entries = toEntries([
      mk('setup:matrix', 'setup', { detail: JSON.stringify(matrix) }),
      mk('setup:lopa', 'setup', { detail: JSON.stringify(lopaSetup) }),
      node,
      dev,
      scen,
      sheet,
      lay1,
      lay2,
    ]);
    const openRoom = discussing(entries, buildIndex(entries), 'Study', node, dev, 'c1', { activeView: 'lopa', activeSheetId: 'sh1' });
    expect(openRoom.lopaScreen?.verdictState).toBe('check');
    expect(openRoom.lopaScreen?.verdictText).toBe('Check independence');
    expect(openRoom.lopaScreen?.mitigatedFrequency).toContain('10⁻⁵');

    entries.set('l2', { ...lay2, values: { ...lay2.values, 'lopa.independentNote': 'Separate relief valve body' } });
    const resolvedRoom = discussing(entries, buildIndex(entries), 'Study', node, dev, 'c1', { activeView: 'lopa', activeSheetId: 'sh1' });
    expect(resolvedRoom.lopaScreen?.verdictState).toBe('met');
    expect(resolvedRoom.lopaScreen?.verdictText).toBe('Meets target');
  });
});

describe('selectedFieldId live single-click sync', () => {
  it('propagates selectedFieldId through discussing() and normalizes risk stage ids', () => {
    const plain = discussing(study, index, 'Study', study.get('n')!, study.get('high')!, 'a');
    expect(plain.selectedFieldId).toBeNull();

    const causeSel = discussing(study, index, 'Study', study.get('n')!, study.get('high')!, 'a', {
      selectedFieldId: 'cause',
    });
    expect(causeSel.selectedFieldId).toBe('cause');

    const sgSel = discussing(study, index, 'Study', study.get('n')!, study.get('high')!, 'a', {
      selectedFieldId: 'safeguards',
    });
    expect(sgSel.selectedFieldId).toBe('safeguards');

    const customSel = discussing(study, index, 'Study', study.get('n')!, study.get('high')!, 'a', {
      selectedFieldId: 'who',
    });
    expect(customSel.selectedFieldId).toBe('who');

    // Accepts both bare stage id ('before') and full column id ('risk:before')
    const bareRiskSel = discussing(study, index, 'Study', study.get('n')!, study.get('high')!, 'a', {
      selectedFieldId: 'before',
    });
    expect(bareRiskSel.selectedFieldId).toBe('risk:before');

    const fullRiskSel = discussing(study, index, 'Study', study.get('n')!, study.get('high')!, 'a', {
      selectedFieldId: 'risk:before',
    });
    expect(fullRiskSel.selectedFieldId).toBe('risk:before');
  });

  it('matches both bare and prefixed risk fields and prioritizes liveEdit over selectedFieldId', () => {
    const riskField = { id: 'risk:before', type: 'risk' as const };
    const textField = { id: 'consequence', type: 'text' as const };
    expect(matchesRoomField(riskField, 'risk:before')).toBe(true);
    expect(matchesRoomField(riskField, 'before')).toBe(true);
    expect(matchesRoomField(riskField, 'after')).toBe(false);
    expect(matchesRoomField(textField, 'consequence')).toBe(true);
    expect(matchesRoomField(textField, null)).toBe(false);

    expect(normalizeSelectedFieldId([riskField, textField], 'before')).toBe('risk:before');
    expect(normalizeSelectedFieldId([riskField, textField], 'consequence')).toBe('consequence');
    expect(normalizeSelectedFieldId([riskField, textField], null)).toBeNull();

    expect(activeRoomFieldId({ selectedFieldId: 'safeguards', liveEdit: null })).toBe('safeguards');
    expect(
      activeRoomFieldId({
        selectedFieldId: 'safeguards',
        liveEdit: { cell: 'a:detail', fieldId: 'consequence', text: 'Overfill' },
      }),
    ).toBe('consequence');
    expect(activeRoomFieldId({ selectedFieldId: null, liveEdit: null })).toBeNull();
  });
});

describe('Room View layout transitions and stuck Risk Matrix prevention', () => {
  const hazopData = { activeView: 'hazop' as const, lopaScreen: null, checklistScreen: null };
  const setupData = { activeView: 'setup' as const, lopaScreen: null, checklistScreen: null };
  const checklistData = {
    activeView: 'checklists' as const,
    lopaScreen: null,
    checklistScreen: { title: 'Checklist 1', done: 1, total: 2, items: [] },
  };
  const lopaData = {
    activeView: 'lopa' as const,
    lopaScreen: {
      id: 'sh1',
      title: 'Overpressure',
      initiatingEvent: 'Valve fails open',
      initiatingFrequency: '0.1 /yr',
      targetFrequency: '1e-4 /yr',
      mitigatedFrequency: '1e-5 /yr',
      verdictState: 'met' as const,
      verdictText: 'Meets target',
      layers: [],
      modifiers: [],
    },
    checklistScreen: null,
  };

  it('never hijacks Sheet or Spotlight with a Risk Matrix when main window is on Study setup', () => {
    expect(resolveRoomView('sheet', setupData, true)).toEqual({
      primary: 'hazop',
      fullPanel: null,
      splitPanel: null,
      showHistory: true,
      canToggleHistory: true,
    });
    expect(resolveRoomView('sheet', setupData, false)).toEqual({
      primary: 'hazop',
      fullPanel: null,
      splitPanel: null,
      showHistory: false,
      canToggleHistory: true,
    });
    expect(resolveRoomView('spotlight', setupData, true)).toEqual({
      primary: 'hazop',
      fullPanel: null,
      splitPanel: null,
      showHistory: false,
      canToggleHistory: false,
    });
  });

  it('never renders two Risk Matrices in Split + Matrix and cleanly clears matrix when returning to Sheet', () => {
    for (const data of [setupData, hazopData]) {
      const matrixPlan = resolveRoomView('matrix', data, true);
      expect(matrixPlan.fullPanel).toBe('matrix');
      expect(matrixPlan.splitPanel).toBeNull();
      expect(matrixPlan.showHistory).toBe(false);

      const splitMatrixPlan = resolveRoomView('split-matrix', data, true);
      expect(splitMatrixPlan.primary).toBe('hazop');
      expect(splitMatrixPlan.fullPanel).toBeNull();
      expect(splitMatrixPlan.splitPanel).toBe('matrix');
      expect(splitMatrixPlan.showHistory).toBe(false);

      // Switching back from Matrix or Split + Matrix -> Sheet always renders pure Sheet with zero matrix mounted
      const backToSheet = resolveRoomView('sheet', data, true);
      expect(backToSheet.primary).toBe('hazop');
      expect(backToSheet.fullPanel).toBeNull();
      expect(backToSheet.splitPanel).toBeNull();
      expect(backToSheet.showHistory).toBe(true);
    }
  });

  it('only shows Recorded history when on Sheet + HAZOP, never stacked under LOPA, Checklists, or side panels', () => {
    expect(resolveRoomView('sheet', lopaData, true)).toEqual({
      primary: 'lopa',
      fullPanel: null,
      splitPanel: null,
      showHistory: false,
      canToggleHistory: false,
    });
    expect(resolveRoomView('sheet', checklistData, true)).toEqual({
      primary: 'checklists',
      fullPanel: null,
      splitPanel: null,
      showHistory: false,
      canToggleHistory: false,
    });
    expect(resolveRoomView('split-pid', setupData, true)).toEqual({
      primary: 'hazop',
      fullPanel: null,
      splitPanel: 'pid',
      showHistory: false,
      canToggleHistory: false,
    });
    expect(resolveRoomView('pid', hazopData, true)).toEqual({
      primary: 'hazop',
      fullPanel: 'pid',
      splitPanel: null,
      showHistory: false,
      canToggleHistory: false,
    });
  });
});


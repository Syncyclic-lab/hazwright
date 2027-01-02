import { describe, expect, it } from 'vitest';
import {
  assess,
  causeOf,
  checkAnswer,
  EMPTY_SETUP,
  formatNumber,
  frequencyWords,
  kept,
  layerInput,
  needsFor,
  notCounted,
  parseNumber,
  sheetLabel,
  shown,
  silFor,
  sumOf,
  summarize,
  targetFor,
  unlisted,
  usualLayerAction,
  written,
  type LayerInput,
  type LopaSetup,
  type Looks,
} from './lopa';
import { buildIndex, toEntries, type Entry } from './model';

const all = ['independent', 'specific'];
const SETUP: LopaSetup = {
  ...EMPTY_SETUP,
  checks: [
    { id: 'independent', name: 'Independent' },
    { id: 'specific', name: 'Specific' },
  ],
};
const layer = (name: string, pfd: string, passed = all): LayerInput => ({ name, pfd, passed });
const base = { frequency: '0.1', modifiers: [], layers: [] as LayerInput[], target: 1e-4 };

describe('assess', () => {
  it('multiplies the frequency by every modifier and counted layer', () => {
    const verdict = assess(
      { ...base, modifiers: [{ name: 'Ignition', chance: '0.5' }], layers: [layer('Alarm', '0.1')] },
      SETUP,
    );
    expect(verdict).toMatchObject({ state: 'short', mitigated: 0.005, factor: 50 });
  });

  it('calls an exact hit on the target met, despite computer rounding', () => {
    const verdict = assess({ ...base, layers: [layer('A', '0.1'), layer('B', '0.1'), layer('C', '0.1')] }, SETUP);
    expect(verdict).toMatchObject({ state: 'met', mitigated: 1e-4 });
  });

  it('gives no credit to a layer until every check is ticked', () => {
    const layers = [layer('Alarm', '0.1', ['independent'])];
    expect(assess({ ...base, layers }, SETUP)).toMatchObject({ factor: 1000 });
    expect(assess({ ...base, layers }, { ...SETUP, requireChecks: false })).toMatchObject({ factor: 100 });
  });

  it('never passes a sheet with a missing number', () => {
    expect(assess({ ...base, frequency: '' }, SETUP).state).toBe('incomplete');
    expect(assess({ ...base, frequency: '0' }, SETUP).state).toBe('incomplete');
    expect(assess({ ...base, target: null }, SETUP).state).toBe('incomplete');
  });

  it('takes no credit for a wrong chance or PFD', () => {
    const verdict = assess(
      { ...base, modifiers: [{ name: 'Ignition', chance: '5' }], layers: [layer('A', '2')] },
      SETUP,
    );
    expect(verdict).toMatchObject({ mitigated: 0.1, warnings: [expect.stringContaining('Ignition')] });
  });

  it('warns when the same layer is counted twice', () => {
    const verdict = assess({ ...base, layers: [layer('Alarm', '0.1'), layer(' alarm ', '0.1')] }, SETUP);
    expect(verdict).toMatchObject({ warnings: [expect.stringContaining('twice')] });
  });
});

it('names the safety integrity level that would close the gap', () => {
  expect([10, 11, 100, 101, 1000, 1001, 10001].map((f) => needsFor(f).match(/SIL \d|design/)?.[0])).toEqual([
    'SIL 1',
    'SIL 1',
    'SIL 1',
    'SIL 2',
    'SIL 2',
    'SIL 3',
    'design',
  ]);
});

it('reads numbers the way engineers write them, and nothing else', () => {
  expect(['0.01', '1e-2', '1/100', ' .5 '].map(parseNumber)).toEqual([0.01, 0.01, 0.01, 0.5]);
  expect(['', 'often', '-1', '1/0', '1/2/3', '0x10', 'Infinity'].map(parseNumber)).toEqual(Array(7).fill(null));
});

describe('the look of a number', () => {
  const all = [1, 0.1, 0.01, 0.0001, 0.000123456, 50, 9999, 123456, 0];
  const as = (looks: Looks) => all.map((value) => formatNumber(value, looks));

  it('writes ordinary numbers out, and small or large ones the way the team chose', () => {
    expect(as('power')).toEqual(['1', '0.1', '0.01', '1 × 10⁻⁴', '1.23 × 10⁻⁴', '50', '1 × 10⁴', '1.23 × 10⁵', '0']);
    expect(as('exponent')).toEqual(['1', '0.1', '0.01', '1E-4', '1.23E-4', '50', '1E4', '1.23E5', '0']);
    expect(as('plain')).toEqual(['1', '0.1', '0.01', '0.0001', '0.000123', '50', '10000', '123000', '0']);
  });

  it('shows what was typed in the same look, and leaves the words of a mistake alone', () => {
    const { numbers, looks } = EMPTY_SETUP;
    const typed = ['1/100', '1e-2', '0.01', '1e-5', '0.012345', '', 'often'];
    expect(typed.map((text) => written(text, { numbers, looks }))).toEqual([
      '0.01',
      '0.01',
      '0.01',
      '1 × 10⁻⁵',
      '0.012345',
      '',
      'often',
    ]);
    expect(['0.01', '1e-5', '0.03', ''].map((text) => written(text, { numbers: 'factor', looks }))).toEqual([
      '100',
      '100,000',
      '33.33',
      '',
    ]);
  });
});

it('sets targets by severity until the team chooses its own', () => {
  const severities = ['1', '2', '3', '4', '5'];
  expect(severities.map((s) => targetFor(SETUP, severities, s))).toEqual([0.1, 0.01, 0.001, 0.0001, 0.00001]);
  expect(targetFor({ ...SETUP, targets: { '5': 1e-6 } }, severities, '5')).toBe(1e-6);
  expect(targetFor(SETUP, severities, 'gone')).toBeNull();
});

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

it('works out each sheet in a study and links it back to its cause', () => {
  const matrix = { severities: [{ id: 's1' }, { id: 's2' }] };
  const entries = toEntries([
    entry('setup:matrix', 'setup', { detail: JSON.stringify(matrix) }),
    entry('setup:lopa', 'setup', { detail: JSON.stringify(SETUP) }),
    entry('n', 'node'),
    entry('d', 'deviation', { parent: 'n' }),
    entry('c', 'scenario', { parent: 'd' }),
    entry('trip', 'safeguard'),
    entry('alarm', 'safeguard'),
    entry('k1', 'link', { parent: 'c', item: 'trip' }),
    entry('k2', 'link', { parent: 'c', item: 'alarm' }),
    entry('sheet', 'lopa', { values: { 'lopa.from': 'c', 'lopa.frequency': '0.1', 'lopa.severity': 's2' } }),
    entry('layer', 'layer', {
      parent: 'sheet',
      text: 'Trip',
      values: { 'lopa.pfd': '1e-4', 'lopa.check.independent': 'yes', 'lopa.check.specific': 'yes' },
    }),
  ]);
  const index = buildIndex(entries);
  // The worst of two severities has a target of 1e-5, which 0.1 × 1e-4 just meets.
  expect(summarize(entries, index).map((s) => s.verdict.state)).toEqual(['met']);
  const sheet = entries.get('sheet')!;
  expect(causeOf(entries, sheet)?.node.id).toBe('n');
  expect(unlisted(entries, index, sheet).map((s) => s.id)).toEqual(['alarm']);
});

describe('the equation strip', () => {
  it('shows each term, counting only what earns credit', () => {
    const input = {
      ...base,
      modifiers: [{ name: 'Ignition', chance: '0.5' }],
      layers: [layer('Alarm', '0.1'), layer('Trip', '0.01', []), layer('Valve', '0.01')],
    };
    expect(sumOf(input, SETUP)).toMatchObject({
      frequency: 0.1,
      modifiers: { counted: 1, total: 1, product: 0.5 },
      layers: { counted: 2, total: 3, product: 0.001 },
      mitigated: 5e-5,
    });
    expect(sumOf({ ...input, frequency: '' }, SETUP).mitigated).toBeNull();
    expect(sumOf(input, { ...SETUP, showModifiers: false }).mitigated).toBe(1e-4);
  });

  it('names the band a single safety function would need', () => {
    expect([10, 11, 100, 1000, 10000, 10001].map(silFor)).toEqual([
      'below SIL 1',
      'SIL 1',
      'SIL 1',
      'SIL 2',
      'SIL 3',
      'beyond one function',
    ]);
  });
});

describe('writing by reduction factor', () => {
  it('shows the inverse of what the study holds', () => {
    expect(['0.01', '0.1', '1e-5', '1/100', '0.03', '', 'about ten'].map((v) => shown(v, 'factor'))).toEqual([
      '100',
      '10',
      '100000',
      '100',
      '33.33',
      '',
      'about ten',
    ]);
    expect(shown('0.01', 'probability')).toBe('0.01');
  });

  it('keeps a typed factor as the probability it means', () => {
    expect(['100', '1e5', '3/2', '', '0', 'ten'].map((v) => kept(v, 'factor'))).toEqual([
      '1/100',
      '1/1e5',
      '2/3',
      '',
      '0',
      'ten',
    ]);
    expect(kept('0.01', 'probability')).toBe('0.01');
  });

  it('gives the same verdict as probabilities for the same layers', () => {
    const typed = (numbers: 'probability' | 'factor', frequency: string, pfd: string) =>
      assess(
        { ...base, frequency: kept(frequency, numbers), layers: [layer('Alarm', kept(pfd, numbers))] },
        { ...SETUP, numbers },
      );
    // Once a year in 10 with a factor of 100 is 0.1 a year with a PFD of 0.01.
    expect(typed('factor', '10', '100')).toMatchObject({ state: 'short', mitigated: 0.001, factor: 10 });
    expect(typed('probability', '0.1', '0.01')).toMatchObject({ state: 'short', mitigated: 0.001, factor: 10 });
  });

  it('takes no credit for a factor below one, and says so in factor words', () => {
    const verdict = assess({ ...base, layers: [layer('A', kept('0.5', 'factor'))] }, { ...SETUP, numbers: 'factor' });
    expect(verdict).toMatchObject({ mitigated: 0.1, needs: expect.stringContaining('SIL') });
    expect(frequencyWords(1e-5, { numbers: 'factor', looks: 'power' })).toBe('1 in 100,000 years');
    expect(frequencyWords(1, { numbers: 'factor', looks: 'power' })).toBe('1 in 1 year');
  });
});

describe('causeOf and unlisted with cause > scenario sub-rows', () => {
  it('resolves cause wording from parent cause record and safeguards from scenario, plus legacy fallback', async () => {
    const { causeOf, KEY, unlisted } = await import('./lopa');
    const { buildIndex } = await import('./model');
    const { entry, subrowStudy } = await import('./walk-fixture');

    const shSub = entry('lopa-sub', 'lopa', { text: 'Flare lift', values: { [KEY.from]: 's1b' } });
    const shLegacy = entry('lopa-leg', 'lopa', { text: 'Legacy', values: { [KEY.from]: 'l1' } });
    const entries = subrowStudy([shSub, shLegacy]);
    const index = buildIndex(entries);

    const fromSub = causeOf(entries, shSub);
    expect(fromSub?.node.id).toBe('n1');
    expect(fromSub?.deviation.id).toBe('d1');
    expect(fromSub?.cause.id).toBe('s1b');
    expect(fromSub?.causeEntry.id).toBe('c1');
    expect(fromSub?.text).toBe('Level transmitter reads low');
    expect(fromSub?.consequence).toBe('Relief valve lifts to flare');
    expect(unlisted(entries, index, shSub).map((s) => s.text)).toEqual(['High-high level trip']);

    const fromLeg = causeOf(entries, shLegacy);
    expect(fromLeg?.node.id).toBe('n1');
    expect(fromLeg?.deviation.id).toBe('d2');
    expect(fromLeg?.cause.id).toBe('l1');
    expect(fromLeg?.text).toBe('Legacy cause wording');
    expect(fromLeg?.consequence).toBe('Legacy consequence');
    expect(unlisted(entries, index, shLegacy).map((s) => s.text)).toEqual(['High level alarm']);
  });
});

describe('usualEventValues', () => {
  it('keeps an existing HAZOP cause wording and updates only frequency, while filling name when blank', async () => {
    const { KEY, usualEventValues } = await import('./lopa');
    expect(usualEventValues('Road tanker runs empty', 'Pump or compressor stops', '0.1')).toEqual({
      [KEY.frequency]: '0.1',
    });
    expect(usualEventValues('', 'Pump or compressor stops', '0.1')).toEqual({
      [KEY.event]: 'Pump or compressor stops',
      [KEY.frequency]: '0.1',
    });
    expect(usualEventValues('   ', 'Control system (BPCS) loop fails', '0.1')).toEqual({
      [KEY.event]: 'Control system (BPCS) loop fails',
      [KEY.frequency]: '0.1',
    });
  });

  it('replaces a previously picked usual-value name on a second pick, while keeping custom wording', async () => {
    const { KEY, usualEventValues } = await import('./lopa');
    // 1. Blank sheet -> pick usual value A
    const first = usualEventValues('', 'Pump or compressor stops', '0.1');
    expect(first).toEqual({
      [KEY.event]: 'Pump or compressor stops',
      [KEY.frequency]: '0.1',
    });
    // 2. Immediately pick usual value B -> name and frequency both update
    const second = usualEventValues(first[KEY.event], 'Control system (BPCS) loop fails', '0.1');
    expect(second).toEqual({
      [KEY.event]: 'Control system (BPCS) loop fails',
      [KEY.frequency]: '0.1',
    });
    const third = usualEventValues(second[KEY.event], 'Relief valve opens early', '0.01');
    expect(third).toEqual({
      [KEY.event]: 'Relief valve opens early',
      [KEY.frequency]: '0.01',
    });
    // 3. Existing HAZOP cause or custom typed wording stays untouched; only frequency updates
    expect(usualEventValues('Pump or compressor stops on P-101', 'Relief valve opens early', '0.01')).toEqual({
      [KEY.frequency]: '0.01',
    });
    expect(usualEventValues('Road tanker runs empty', 'Relief valve opens early', '0.01')).toEqual({
      [KEY.frequency]: '0.01',
    });
    // Trimmed usual-value name and custom usualNames library are also handled
    expect(usualEventValues('  Pump or compressor stops  ', 'Outside impact', '0.01')).toEqual({
      [KEY.event]: 'Outside impact',
      [KEY.frequency]: '0.01',
    });
    expect(usualEventValues('Valve jams open', 'Line ruptures', '0.001', ['Valve jams open', 'Line ruptures'])).toEqual({
      [KEY.event]: 'Line ruptures',
      [KEY.frequency]: '0.001',
    });
  });
});

describe('independence warnings blocking Target met without altering LOPA math', () => {
  it('blocks Target met while a double-counted tag warning is open, keeps math untouched, and resolves on uncredit or justification', async () => {
    const { KEY, shortAnswer } = await import('./lopa');
    const matrix = { severities: [{ id: 's1' }] };
    const setup: LopaSetup = {
      ...SETUP,
      targets: { s1: 1e-4 },
    };

    const build = (opts: { uncreditSecond?: boolean; note?: string } = {}) => {
      const entries = toEntries([
        entry('setup:matrix', 'setup', { detail: JSON.stringify(matrix) }),
        entry('setup:lopa', 'setup', { detail: JSON.stringify(setup) }),
        entry('sheet', 'lopa', {
          text: 'Tank Overpressure',
          values: {
            [KEY.event]: 'Control valve fails open',
            [KEY.frequency]: '0.1',
            [KEY.severity]: 's1',
          },
        }),
        entry('lay1', 'layer', {
          parent: 'sheet',
          position: 1,
          text: 'Primary credit for PSV-101',
          values: {
            [KEY.pfd]: '0.01',
            [KEY.check('independent')]: 'yes',
            [KEY.check('specific')]: 'yes',
          },
        }),
        entry('lay2', 'layer', {
          parent: 'sheet',
          position: 2,
          text: 'Backup relief PSV-101',
          values: {
            [KEY.pfd]: '0.01',
            ...(opts.uncreditSecond ? {} : { [KEY.check('independent')]: 'yes', [KEY.check('specific')]: 'yes' }),
            ...(opts.note !== undefined ? { ['lopa.independentNote']: opts.note } : {}),
          },
        }),
      ]);
      const index = buildIndex(entries);
      return summarize(entries, index)[0]!;
    };

    // 1. Open double-counted tag warning: math is 0.1 * 0.01 * 0.01 = 1e-5 (<= 1e-4), NOT changed,
    //    but verdict must NOT be 'met' / 'Target met'.
    const open = build();
    expect(open.verdict.state).toBe('check');
    expect(shortAnswer(open.verdict)).toBe('Check independence');
    expect(shortAnswer(open.verdict)).not.toMatch(/target met/i);
    if (open.verdict.state !== 'incomplete') {
      expect(open.verdict.mitigated).toBe(1e-5);
    }

    // 2. Uncrediting the duplicate layer resolves the warning and updates the verdict cleanly (0.1 * 0.01 = 1e-3 > 1e-4 -> short by 10x).
    const uncredited = build({ uncreditSecond: true });
    expect(uncredited.verdict.state).toBe('short');
    if (uncredited.verdict.state === 'short') {
      expect(uncredited.verdict.mitigated).toBe(1e-3);
      expect(uncredited.verdict.factor).toBe(10);
    }

    // 3. Recording an independence justification keeps both layers counted (mitigated = 1e-5) and restores 'met' / 'Target met'.
    const justified = build({ note: 'Separate physical PSV-101B body on dedicated nozzle' });
    expect(justified.verdict.state).toBe('met');
    expect(shortAnswer(justified.verdict)).toBe('Target met');
    if (justified.verdict.state === 'met') {
      expect(justified.verdict.mitigated).toBe(1e-5);
    }

    // 4. Clearing the justification to whitespace re-blocks 'met'.
    const cleared = build({ note: '   ' });
    expect(cleared.verdict.state).toBe('check');
  });
});

describe('a check on a layer', () => {
  const trip = (values: Record<string, string>) =>
    entry('trip', 'layer', { values: { 'lopa.pfd': '0.01', ...values } });

  it('tells No from a check nobody has answered', () => {
    const layer = trip({ 'lopa.check.independent': 'no' });
    expect(checkAnswer(layer, 'independent')).toBe('no');
    expect(checkAnswer(layer, 'specific')).toBeNull();
    expect(notCounted(layerInput(layer, SETUP), SETUP)).toBe('Answered No: Independent. Not answered: Specific');
  });

  it('earns credit for Yes alone, however an older study wrote it', () => {
    const counted = (answer: string) =>
      notCounted(layerInput(trip({ 'lopa.check.independent': answer, 'lopa.check.specific': 'yes' }), SETUP), SETUP) === null;
    expect(['yes', 'true', '1', 'no', 'false', ''].map(counted)).toEqual([true, true, true, false, false, false]);
  });
});

it('tells two sheets on one deviation apart by their consequence', () => {
  const sheet = (id: string, text: string, detail: string, event = '') =>
    entry(id, 'lopa', { text, detail, values: { 'lopa.from': 'c', 'lopa.event': event } });
  const entries = toEntries([
    entry('n', 'node', { text: 'Feed drum' }),
    entry('d', 'deviation', { parent: 'n', text: 'High level' }),
    entry('c', 'scenario', { parent: 'd', text: '' }),
  ]);
  expect(sheetLabel(entries, sheet('a', 'Feed drum: High level', 'Drum overfills'))).toEqual({
    name: 'Drum overfills',
    about: 'High level (Feed drum)',
  });
  expect(sheetLabel(entries, sheet('b', 'Overfill, night shift', '', 'Valve sticks'))).toEqual({
    name: 'Valve sticks',
    about: 'Overfill, night shift · High level (Feed drum)',
  });
  expect(sheetLabel(entries, entry('e', 'lopa', { text: 'New LOPA' }))).toEqual({ name: 'New LOPA', about: '' });
  expect(sheetLabel(entries, entry('f', 'lopa', { text: '' })).name).toBe('(untitled)');
});

it('puts a usual value on a layer and keeps the words it came with', () => {
  const row = { name: 'Dike or bund', value: '0.01' };
  const pfd = { do: 'setValues', id: 'x', values: { 'lopa.pfd': '0.01' } };
  expect(usualLayerAction(entry('x', 'layer', { text: 'Relief valve PSV-101' }), row)).toEqual(pfd);
  expect(usualLayerAction(entry('x', 'layer', { text: '' }), row)).toMatchObject({
    do: 'batch',
    actions: [{ do: 'setText', value: 'Dike or bund' }, pfd],
  });
});

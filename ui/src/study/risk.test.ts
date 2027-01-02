import { describe, expect, it } from 'vitest';
import { defaultBannerFolded, nextUnfoldForNew } from '../worksheets/NodeBanner';
import {
  afterPick,
  arrive,
  chipText,
  clearValues,
  codesStartingWith,
  flushCode,
  frequencyMeaning,
  FRESH_CODES,
  matchLevel,
  NO_SUCH_LEVEL,
  placeBeside,
  rankAt,
  rankSource,
  ratingOf,
  ratingsAt,
  ratingText,
  readEntry,
  severityMeaning,
  shortNames,
  textOn,
  typeCode,
  unsetRankRequirements,
  type Level,
  type Matrix,
} from './risk';

const level = (id: string, code: string, name = id): Level => ({
  id,
  code,
  name,
  description: '',
  byCategory: {},
  perYear: null,
});

const matrix: Matrix = {
  severities: [level('s1', '1', 'Minor'), level('s2', '2', 'Major')],
  likelihoods: [level('l1', 'A', 'Rare'), level('l2', 'B', 'Likely'), level('l3', 'C', 'Frequent')],
  risks: [
    { id: 'low', name: 'Low', color: '#24a148', action: '' },
    { id: 'high', name: 'High', color: '#da1e28', action: '' },
  ],
  categories: [
    { id: 'people', name: 'People' },
    { id: 'assets', name: 'Assets' },
  ],
  stages: [{ id: 'before', name: 'Before' }],
  cells: [
    ['low', 'low'],
    ['low', 'high'],
    ['high', 'high'],
  ],
  severityOnRows: false,
  locked: false,
};

/** 2022-style numeric matrix: 1-5 on both axes, three consequence categories. */
const numericMatrix: Matrix = {
  severities: [1, 2, 3, 4, 5].map((n) => level(`s${n}`, String(n), `Sev ${n}`)),
  likelihoods: [1, 2, 3, 4, 5].map((n) => level(`l${n}`, String(n), `Freq ${n}`)),
  risks: [{ id: 'r1', name: 'Low', color: '#24a148', action: '' }],
  categories: [
    { id: 'public', name: 'Public safety' },
    { id: 'employee', name: 'Employee' },
    { id: 'environment', name: 'Environment' },
  ],
  stages: [{ id: 'before', name: 'Before' }],
  cells: Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => 'r1')),
  severityOnRows: false,
  locked: false,
};

/** Matrix with multi-letter severity codes like N/Lo/Me/H/VH. */
const letterMatrix: Matrix = {
  severities: [
    level('sn', 'N', 'Negligible'),
    level('slo', 'Lo', 'Low'),
    level('sme', 'Me', 'Medium'),
    level('sh', 'H', 'High'),
    level('svh', 'VH', 'Very High'),
  ],
  likelihoods: [level('l1', '1', 'Rare'), level('l2', '2', 'Unlikely'), level('l3', '3', 'Possible')],
  risks: [{ id: 'r1', name: 'Low', color: '#24a148', action: '' }],
  categories: [{ id: 'safety', name: 'Safety' }],
  stages: [{ id: 'before', name: 'Before' }],
  cells: Array.from({ length: 3 }, () => Array.from({ length: 5 }, () => 'r1')),
  severityOnRows: false,
  locked: false,
};

const rated = (values: Record<string, string>) => ratingOf(matrix, { values }, 'before');

describe('rating a cause', () => {
  it('takes the highest rank of any category', () => {
    const rating = rated({ 'risk.before.l': 'l2', 'risk.before.s.people': 's1', 'risk.before.s.assets': 's2' });
    expect(rating.worst?.category.name).toBe('Assets');
    expect(ratingText(rating)).toBe('2B High');
  });
  it('shows what is there when only half is chosen', () => {
    expect(ratingText(rated({ 'risk.before.l': 'l1' }))).toBe('?A');
    expect(ratingText(rated({ 'risk.before.s.people': 's2' }))).toBe('2?');
    expect(ratingText(rated({}))).toBe('');
  });
  it('says on the button what is still missing', () => {
    expect(chipText(rated({ 'risk.before.l': 'l2', 'risk.before.s.people': 's2' }))).toBe('2B High');
    expect(chipText(rated({ 'risk.before.l': 'l1' }))).toBe('Needs severity');
    expect(chipText(rated({ 'risk.before.s.people': 's2' }))).toBe('Needs frequency');
    expect(chipText(rated({}))).toBe('Matrix');
  });
  it('ignores a level that was removed from the matrix', () => {
    expect(ratingText(rated({ 'risk.before.l': 'gone', 'risk.before.s.people': 'gone' }))).toBe('');
  });
  it('reads a cell of the grid', () => {
    expect(rankAt(matrix, 'l2', 's2')?.id).toBe('high');
    expect(rankAt(matrix, 'l9', 's2')).toBeUndefined();
  });
  it('picks readable text for a colour', () => {
    expect(textOn('#f1c21b')).toBe('#000000');
    expect(textOn('#000000')).toBe('#ffffff');
  });
});

describe('where a rank comes from', () => {
  const source = (values: Record<string, string>) => rankSource(numericMatrix, ratingOf(numericMatrix, { values }, 'before'));

  it('names the category and both levels', () => {
    expect(source({ 'risk.before.l': 'l2', 'risk.before.s.employee': 's5' })).toBe('EMP 5 / 2');
    const worst = rated({ 'risk.before.l': 'l2', 'risk.before.s.people': 's1', 'risk.before.s.assets': 's2' });
    expect(rankSource(matrix, worst)).toBe('ASS 2 / B');
  });
  it('puts a dash for what is not chosen yet', () => {
    expect(source({ 'risk.before.s.employee': 's5' })).toBe('EMP 5 / –');
    expect(source({ 'risk.before.l': 'l2' })).toBe('– / 2');
    expect(source({})).toBe('');
  });
  it('gives two categories different short names', () => {
    const names = shortNames([
      { id: 'a', name: 'Environment' },
      { id: 'b', name: 'Environmental cost' },
      { id: 'c', name: 'Business loss' },
    ]);
    expect([...names.values()]).toEqual(['ENVIRONMENT', 'ENVIRONMENTA', 'BUS']);
  });
});

describe('typing in severity and frequency dropdowns', () => {
  it('matches exact code, name, or full label case-insensitively', () => {
    expect(matchLevel(matrix.severities, '2')?.id).toBe('s2');
    expect(matchLevel(matrix.severities, 'major')?.id).toBe('s2');
    expect(matchLevel(matrix.severities, '  2   MAJOR  ')?.id).toBe('s2');
    expect(matchLevel(matrix.likelihoods, 'c')?.id).toBe('l3');
    expect(matchLevel(matrix.likelihoods, 'Frequent')?.id).toBe('l3');
    expect(matchLevel(letterMatrix.severities, 'lo')?.id).toBe('slo');
    expect(matchLevel(letterMatrix.severities, 'VH')?.id).toBe('svh');
    expect(matchLevel(letterMatrix.severities, 'very high')?.id).toBe('svh');
  });

  it('rejects partial text and accidental sentences with NO_SUCH_LEVEL', () => {
    expect(NO_SUCH_LEVEL).toBe('No such level');
    // "Check the trip" starts with 'C' (a frequency code) and must never match.
    expect(readEntry(matrix.likelihoods, 'Check the trip')).toEqual({ kind: 'unknown' });
    expect(readEntry(matrix.likelihoods, 'Check the trip every year')).toEqual({ kind: 'unknown' });
    expect(readEntry(matrix.severities, 'Maj')).toEqual({ kind: 'unknown' });
    expect(readEntry(letterMatrix.severities, 'L')).toEqual({ kind: 'unknown' });
    expect(readEntry(letterMatrix.severities, 'V')).toEqual({ kind: 'unknown' });
    expect(readEntry(matrix.severities, '2B')).toEqual({ kind: 'unknown' });
  });

  it('distinguishes empty clear from whitespace-only keep', () => {
    expect(readEntry(matrix.severities, '')).toEqual({ kind: 'clear' });
    expect(readEntry(matrix.severities, '   ')).toEqual({ kind: 'keep' });
    expect(readEntry(letterMatrix.severities, 'me')).toEqual({ kind: 'set', level: letterMatrix.severities[2] });
  });
});

describe('matrix keyboard entry: item A and multi-key codes', () => {
  it('item A: 5,3 on public -> switch to employee 4 -> switch to environment 2 keeps frequency at 3', () => {
    const values: Record<string, string> = {};
    let current = 'public';
    let { visit, codes } = arrive(false, false);
    let likelihoodChosen = false;

    const press = (key: string) => {
      const step = typeCode(numericMatrix, codes, key);
      codes = step.state;
      for (const pick of step.picks) {
        if (pick.axis === 'severity') {
          values[`risk.before.s.${current}`] = pick.level.id;
          visit.severity = true;
        } else {
          values['risk.before.l'] = pick.level.id;
          visit.likelihood = true;
        }
        const flow = afterPick({
          categories: numericMatrix.categories.map((c) => c.id),
          current,
          hasSeverity: Boolean(values[`risk.before.s.${current}`]),
          hasLikelihood: Boolean(values['risk.before.l']),
          visit,
          likelihoodChosen,
        });
        if (pick.axis === 'likelihood') likelihoodChosen = true;
        if (flow !== 'stay' && flow !== 'close') {
          current = flow.go;
          ({ visit, codes } = arrive(Boolean(values[`risk.before.s.${current}`]), Boolean(values['risk.before.l'])));
        }
        return flow;
      }
      return 'stay';
    };

    // Step 1: 5 then 3 for public safety -> auto-advances to employee
    expect(press('5')).toBe('stay');
    expect(values['risk.before.s.public']).toBe('s5');
    expect(press('3')).toEqual({ go: 'employee' });
    expect(values['risk.before.l']).toBe('l3');
    expect(current).toBe('employee');

    // Step 2: click employee (arrive resets last='likelihood') and type 4 -> auto-advances to environment
    ({ visit, codes } = arrive(Boolean(values['risk.before.s.employee']), Boolean(values['risk.before.l'])));
    expect(codes.last).toBe('likelihood');
    expect(press('4')).toEqual({ go: 'environment' });
    expect(values['risk.before.s.employee']).toBe('s4');
    expect(values['risk.before.l']).toBe('l3');

    // Step 3: click environment (arrive resets last='likelihood') and type 2 -> closes, frequency stays 3
    ({ visit, codes } = arrive(Boolean(values['risk.before.s.environment']), Boolean(values['risk.before.l'])));
    expect(codes.last).toBe('likelihood');
    expect(press('2')).toBe('close');
    expect(values['risk.before.s.environment']).toBe('s2');
    expect(values['risk.before.l']).toBe('l3');
  });

  it('never drops unambiguous two-key codes like Lo or VH even after a long pause', () => {
    const step1 = typeCode(letterMatrix, FRESH_CODES, 'l');
    expect(step1.waiting).toBe(true);
    expect(step1.expires).toBe(false); // No 0.65s timeout on unambiguous prefix!
    expect(step1.picks).toEqual([]);
    expect(codesStartingWith(letterMatrix, step1.state.buffer)).toEqual(['Lo']);

    const step2 = typeCode(letterMatrix, step1.state, 'o');
    expect(step2.waiting).toBe(false);
    expect(step2.picks).toEqual([{ axis: 'severity', level: letterMatrix.severities[1] }]);

    // Mistyped prefix followed by another valid code recovers immediately
    const mistyped = typeCode(letterMatrix, FRESH_CODES, 'v');
    expect(mistyped.waiting).toBe(true);
    expect(mistyped.expires).toBe(false);
    const recovered = typeCode(letterMatrix, mistyped.state, '3');
    expect(recovered.picks).toEqual([{ axis: 'likelihood', level: letterMatrix.likelihoods[2] }]);
  });

  it('handles overlapping prefix codes (1 vs 10) via flushCode or next key', () => {
    const overlapMatrix: Matrix = {
      ...matrix,
      severities: [level('s1', '1', 'One'), level('s10', '10', 'Ten')],
    };
    const s1 = typeCode(overlapMatrix, FRESH_CODES, '1');
    expect(s1.waiting).toBe(true);
    expect(s1.expires).toBe(true);
    expect(codesStartingWith(overlapMatrix, s1.state.buffer)).toEqual(['10']);

    // Completing '10'
    const s10 = typeCode(overlapMatrix, s1.state, '0');
    expect(s10.picks).toEqual([{ axis: 'severity', level: overlapMatrix.severities[1] }]);

    // Flushing after timeout applies '1' instead of dropping it
    const flushed = flushCode(overlapMatrix, s1.state);
    expect(flushed.picks).toEqual([{ axis: 'severity', level: overlapMatrix.severities[0] }]);

    // Typing frequency 'b' right after '1' emits both '1' and 'B'
    const both = typeCode(overlapMatrix, s1.state, 'b');
    expect(both.picks).toEqual([
      { axis: 'severity', level: overlapMatrix.severities[0] },
      { axis: 'likelihood', level: overlapMatrix.likelihoods[1] },
    ]);
  });
});

describe('auto-advance, per-category clear, and viewport clamping', () => {
  it('closes immediately for a single-category matrix once both values are picked', () => {
    expect(
      afterPick({
        categories: ['safety'],
        current: 'safety',
        hasSeverity: true,
        hasLikelihood: false,
        visit: { severity: true, likelihood: false, hadBoth: false },
        likelihoodChosen: false,
      }),
    ).toBe('stay');
    expect(
      afterPick({
        categories: ['safety'],
        current: 'safety',
        hasSeverity: true,
        hasLikelihood: true,
        visit: { severity: true, likelihood: true, hadBoth: false },
        likelihoodChosen: true,
      }),
    ).toBe('close');
  });

  it('clears one category, frequency, or all ratings independently', () => {
    expect(clearValues(numericMatrix, 'before', { category: 'employee' })).toEqual({
      'risk.before.s.employee': '',
    });
    expect(clearValues(numericMatrix, 'before', 'likelihood')).toEqual({
      'risk.before.l': '',
    });
    expect(clearValues(numericMatrix, 'before', 'all')).toEqual({
      'risk.before.l': '',
      'risk.before.s.public': '',
      'risk.before.s.employee': '',
      'risk.before.s.environment': '',
    });
  });

  it('keeps the matrix window inside a 1280x800 viewport even near the bottom or when tall', () => {
    const nearBottom = placeBeside(
      { left: 900, right: 1020, top: 720, bottom: 750 },
      { width: 620, height: 540 },
      { width: 1280, height: 800 },
    );
    expect(nearBottom.top).toBeGreaterThanOrEqual(8);
    expect(nearBottom.top + nearBottom.maxHeight).toBeLessThanOrEqual(792);
    expect(nearBottom.left).toBeGreaterThanOrEqual(8);

    const tallerThanScreen = placeBeside(
      { left: 50, right: 170, top: 600, bottom: 630 },
      { width: 700, height: 920 },
      { width: 1280, height: 800 },
    );
    expect(tallerThanScreen.top).toBe(8);
    expect(tallerThanScreen.maxHeight).toBe(784);
    expect(tallerThanScreen.left).toBe(178); // flipped to the right of the anchor
  });
});

describe('NodeBanner fold decisions (item 10)', () => {
  it('folds by default unless saved open', () => {
    expect(defaultBannerFolded(null)).toBe(true);
    expect(defaultBannerFolded('open')).toBe(false);
    expect(defaultBannerFolded('folded')).toBe(true);
  });

  it('unfolds when a new node is added and stays unfolded while filling its fields', () => {
    // New node added (count 1 -> 2, preview empty)
    const afterAdd = nextUnfoldForNew(
      { count: 1, nodeKey: 'n1:text', unfoldNew: false },
      { count: 2, nodeKey: 'n2:text', preview: '' },
    );
    expect(afterAdd).toBe(true);

    // User fills Design intent on the same new node -> stays unfolded, does not collapse mid-edit
    const whileEditing = nextUnfoldForNew(
      { count: 2, nodeKey: 'n2:text', unfoldNew: true },
      { count: 2, nodeKey: 'n2:text', preview: 'Design intent: Boost pressure' },
    );
    expect(whileEditing).toBe(true);

    // User switches back to an existing filled node -> returns to normal fold state
    const afterSwitch = nextUnfoldForNew(
      { count: 2, nodeKey: 'n2:text', unfoldNew: true },
      { count: 2, nodeKey: 'n1:text', preview: 'Design intent: Remove liquid' },
    );
    expect(afterSwitch).toBe(false);

    // Going to an older node with nothing filled in does not open it either
    expect(
      nextUnfoldForNew({ count: 2, nodeKey: 'n2:text', unfoldNew: true }, { count: 2, nodeKey: 'n1:text', preview: '' }),
    ).toBe(false);
  });
});

describe('unsetRankRequirements (Audit-3 Task 10 / H6)', () => {
  it('returns all four ranks D, C, B, A when unset and none once all are configured', () => {
    const wideMatrix: Matrix = {
      ...matrix,
      risks: [
        { id: 'rd', name: 'D', color: '#24a148', action: 'Acceptable' },
        { id: 'rc', name: 'C', color: '#f1c21b', action: 'Monitor' },
        { id: 'rb', name: 'B', color: '#ff832b', action: 'Action required within 90 days' },
        { id: 'ra', name: 'A', color: '#da1e28', action: 'Immediate action required' },
      ],
    };
    expect(unsetRankRequirements(wideMatrix).map((r) => r.name)).toEqual(['D', 'C', 'B', 'A']);

    const configured: Matrix = {
      ...wideMatrix,
      risks: wideMatrix.risks.map((r, i) => ({ ...r, requiresRecommendation: i >= 2 })),
    };
    expect(unsetRankRequirements(configured)).toEqual([]);
  });
});

describe('ratingsAt', () => {
  it('counts the rows rated in one rating column, and no others', () => {
    const row = (id: string, values: Record<string, string>) => [id, { id, kind: 'scenario' as const, parent: null, item: null, position: 0, text: '', detail: '', values }] as const;
    const entries = new Map([
      row('a', { 'risk.after.l': 'l1', 'risk.after.s.people': 's1' }),
      row('b', { 'risk.after.s.people': 's1' }),
      row('c', { 'risk.before.l': 'l1' }),
      row('d', { 'risk.after.l': '' }),
      row('e', { 'risk.after2.l': 'l1' }),
    ]);
    expect(ratingsAt(entries, 'after')).toBe(2);
    expect(ratingsAt(entries, 'unused')).toBe(0);
  });
});

describe('what a level means', () => {
  const often = (perYear: number) => `${perYear} per year`;

  it('reads the category first, and says nothing when nobody has written it', () => {
    const major = { ...level('s4', '4', 'Major'), byCategory: { people: 'One fatality' } };
    expect(severityMeaning(major, 'people')).toBe('One fatality.');
    expect(severityMeaning(major, 'environment')).toBe('');
    expect(severityMeaning({ ...major, description: 'Severe harm.' }, 'environment')).toBe('Severe harm.');
  });

  it('puts the words of a frequency beside how often it is', () => {
    const likely = { ...level('l4', 'D', 'Likely'), description: 'A few times in the life of the plant', perYear: 0.1 };
    expect(frequencyMeaning(likely, often)).toBe('A few times in the life of the plant. About 0.1 per year.');
    expect(frequencyMeaning({ ...likely, description: '' }, often)).toBe('About 0.1 per year.');
    expect(frequencyMeaning(level('l1', 'A', 'Rare'), often)).toBe('');
  });
});

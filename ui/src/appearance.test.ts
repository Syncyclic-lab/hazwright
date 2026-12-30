import { describe, expect, it } from 'vitest';
import {
  APPEARANCE_ID,
  APPEARANCE_PRESETS,
  appearanceCssVars,
  appearanceOf,
  DEFAULT_APPEARANCE,
  isDefaultAppearance,
  parseAppearance,
  setAppearanceAction,
} from './appearance';
import { toEntries } from './model';

describe('appearance (Gate 5 A22)', () => {
  it('falls back safely on empty/malformed JSON and clamps out-of-range values', () => {
    expect(parseAppearance(undefined)).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance('{bad')).toEqual(DEFAULT_APPEARANCE);
    const clamped = parseAppearance(
      JSON.stringify({
        fontFamily: 'mono',
        fontSizePx: 99,
        lineHeight: 0.4,
        cellPadY: 100,
        cellPadX: 1,
        rowMinHeight: 5,
        headerBg: 'not-a-hex',
        zebraEnabled: true,
        zebraBg: '#EEF2FF',
        borderColor: '#112233',
        accentColor: '#CC4400',
        badgeStyle: 'outline',
        gridLines: 'horizontal',
      }),
    );
    expect(clamped).toEqual({
      fontFamily: 'mono',
      fontSizePx: 18,
      lineHeight: 1.15,
      cellPadY: 16,
      cellPadX: 4,
      rowMinHeight: 22,
      headerBg: DEFAULT_APPEARANCE.headerBg,
      zebraEnabled: true,
      zebraBg: '#eef2ff',
      borderColor: '#112233',
      accentColor: '#cc4400',
      badgeStyle: 'outline',
      gridLines: 'horizontal',
    });
  });

  it('computes live CSS custom properties respecting compact and comfortable density without altering control height', () => {
    const preset = APPEARANCE_PRESETS.find((p) => p.id === 'high-contrast')!.values;
    expect(isDefaultAppearance(DEFAULT_APPEARANCE)).toBe(true);
    expect(isDefaultAppearance(preset)).toBe(false);

    const compactVars = appearanceCssVars(preset, 'compact');
    expect(compactVars['--hw-cell-font']).toBe('14px');
    expect(compactVars['--hw-cell-pad']).toBe('6px 10px');
    expect(compactVars['--hw-sheet-zebra-bg']).toBe('#f1f5f9');
    expect(compactVars['--hw-control-h']).toBeUndefined();

    const comfVars = appearanceCssVars(preset, 'comfortable');
    expect(comfVars['--hw-cell-font']).toBe('15px');
    expect(comfVars['--hw-cell-pad']).toBe('9px 10px');
  });

  it('round-trips via setAppearanceAction and appearanceOf cache', () => {
    const preset = APPEARANCE_PRESETS.find((p) => p.id === 'warm-paper')!.values;
    const action = setAppearanceAction(preset);
    expect(action.do).toBe('setSection');
    expect(action.section).toBe('appearance');
    const entries = toEntries([
      { id: APPEARANCE_ID, kind: 'setup', parent: null, item: null, position: 0, text: 'appearance', detail: action.json, values: {} },
    ]);
    const r1 = appearanceOf(entries);
    const r2 = appearanceOf(entries);
    expect(r1).toBe(r2);
    expect(r1).toEqual(preset);
  });
});

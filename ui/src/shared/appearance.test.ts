import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  APPEARANCE_ID,
  APPEARANCE_PRESETS,
  appearanceCssVars,
  appearanceOf,
  DEFAULT_APPEARANCE,
  FONT_STACKS,
  isDefaultAppearance,
  parseAppearance,
  setAppearanceAction,
} from './appearance';
import { AppearanceTab, presetThumbMetrics } from '../prep/AppearanceTab';
import { toEntries } from '../study/model';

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
    expect(compactVars['--hw-bar-control-h']).toBeUndefined();

    const comfVars = appearanceCssVars(preset, 'comfortable');
    expect(comfVars['--hw-cell-font']).toBe('15px');
    expect(comfVars['--hw-cell-pad']).toBe('9px 10px');
    expect(comfVars['--hw-bar-control-h']).toBeUndefined();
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

  it('shows the owner line under recommendations unless it was turned off', () => {
    expect(parseAppearance('{}').hideRecTracking).toBeUndefined();
    expect(parseAppearance('{"hideRecTracking":false}').hideRecTracking).toBeUndefined();
    expect(parseAppearance('{"hideRecTracking":true}').hideRecTracking).toBe(true);
  });

  it('derives distinct miniature worksheet thumbnail metrics per preset density and font', () => {
    const classic = presetThumbMetrics(APPEARANCE_PRESETS.find((p) => p.id === 'classic')!.values);
    const highContrast = presetThumbMetrics(APPEARANCE_PRESETS.find((p) => p.id === 'high-contrast')!.values);
    const spreadsheet = presetThumbMetrics(APPEARANCE_PRESETS.find((p) => p.id === 'spreadsheet')!.values);
    const warmPaper = presetThumbMetrics(APPEARANCE_PRESETS.find((p) => p.id === 'warm-paper')!.values);

    expect(spreadsheet.density).toBe('compact');
    expect(classic.density).toBe('comfortable');
    expect(highContrast.density).toBe('spacious');
    expect(warmPaper.density).toBe('spacious');

    expect(spreadsheet.rowHeightPx).toBeLessThan(classic.rowHeightPx);
    expect(classic.rowHeightPx).toBeLessThan(highContrast.rowHeightPx);
    expect(spreadsheet.fontSizePx).toBeLessThan(classic.fontSizePx);
    expect(classic.fontSizePx).toBeLessThan(highContrast.fontSizePx);
    expect(warmPaper.fontStack).toBe(FONT_STACKS.serif.stack);
  });

  it('renders full miniature worksheet preview thumbnails inside every preset card', () => {
    const html = renderToStaticMarkup(
      createElement(AppearanceTab, {
        entries: toEntries([]),
        send: () => {}, change: () => {},
        files: { saveMatrix: () => {}, loadMatrix: () => {} },
      }),
    );

    expect(html).not.toContain('preset-swatch');
    expect((html.match(/class="preset-thumb"/g) ?? []).length).toBe(APPEARANCE_PRESETS.length);

    for (const preset of APPEARANCE_PRESETS) {
      expect(html).toContain(`<strong>${preset.name}</strong>`);
      expect(html).toContain(`--thumb-header-bg:${preset.values.headerBg}`);
      expect(html).toContain(`--thumb-border:${preset.values.borderColor}`);
      expect(html).toContain(`--thumb-accent:${preset.values.accentColor}`);
    }

    expect(html).toContain('data-grid-lines="horizontal"');
    expect(html).toContain('data-badge-style="pill"');
    expect(html).toContain('data-badge-style="square"');
    expect(html).toContain('data-badge-style="outline"');
    expect(html).toContain('data-zebra="off"');
    expect(html).toContain('data-zebra="on"');
    expect(html).toContain('is-selected');
    expect(html).toContain('preset-thumb-badge');
  });
});

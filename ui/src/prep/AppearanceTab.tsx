// Study setup -> Look & feel tab: live worksheet customization (Gate 5 A22).
import { useMemo } from 'react';
import {
  APPEARANCE_PRESETS,
  appearanceCssVars,
  appearanceOf,
  DEFAULT_APPEARANCE,
  FONT_STACKS,
  isDefaultAppearance,
  setAppearanceAction,
  type BadgeStyle,
  type GridLineStyle,
  type SheetFontId,
  type WorksheetAppearance,
} from '../shared/appearance';
import { SettingsCard, SettingsGroup } from '../shared/SettingsCard';
import type { SetupProps } from './Setup';
import { Button } from '../shared/ui';

export type PresetThumbDensity = 'compact' | 'comfortable' | 'spacious';

export function presetThumbMetrics(a: WorksheetAppearance): {
  density: PresetThumbDensity;
  rowHeightPx: number;
  fontSizePx: number;
  fontStack: string;
} {
  const density: PresetThumbDensity =
    a.rowMinHeight <= 25 ? 'compact' : a.rowMinHeight >= 32 ? 'spacious' : 'comfortable';
  const rowHeightPx = density === 'compact' ? 15 : density === 'spacious' ? 20 : 18;
  const fontSizePx = Math.max(7.5, Math.min(10.5, Math.round(a.fontSizePx * 0.68 * 4) / 4));
  return {
    density,
    rowHeightPx,
    fontSizePx,
    fontStack: FONT_STACKS[a.fontFamily].stack,
  };
}

const THUMB_ROWS = [
  { cause: 'Valve fails', consequence: 'Overfill V-101', risk: '4D', riskTone: 'high', selected: true },
  { cause: 'LT-101 drift', consequence: 'High level', risk: '3C', riskTone: 'med', selected: false },
  { cause: 'Pump trip', consequence: 'No flow', risk: '2B', riskTone: 'low', selected: false },
] as const;

function PresetThumbnail({ appearance }: { appearance: WorksheetAppearance }) {
  const m = presetThumbMetrics(appearance);
  const style = {
    '--thumb-header-bg': appearance.headerBg,
    '--thumb-zebra-bg': appearance.zebraEnabled ? appearance.zebraBg : 'transparent',
    '--thumb-border': appearance.borderColor,
    '--thumb-accent': appearance.accentColor,
    '--thumb-font': m.fontStack,
    '--thumb-font-size': `${m.fontSizePx}px`,
    '--thumb-row-h': `${m.rowHeightPx}px`,
  } as React.CSSProperties;

  return (
    <span
      className="preset-thumb"
      style={style}
      data-grid-lines={appearance.gridLines}
      data-badge-style={appearance.badgeStyle}
      data-zebra={appearance.zebraEnabled ? 'on' : 'off'}
      data-thumb-density={m.density}
      aria-hidden="true"
    >
      <span className="preset-thumb-head">
        <span className="preset-thumb-cell">Cause</span>
        <span className="preset-thumb-cell">Consequence</span>
        <span className="preset-thumb-cell is-risk">Risk</span>
      </span>
      {THUMB_ROWS.map((row, idx) => (
        <span key={row.cause} className={`preset-thumb-row${idx % 2 === 1 ? ' is-zebra' : ''}`}>
          <span className={`preset-thumb-cell${row.selected ? ' is-selected' : ''}`}>{row.cause}</span>
          <span className="preset-thumb-cell">{row.consequence}</span>
          <span className="preset-thumb-cell is-risk">
            <span className={`preset-thumb-badge tone-${row.riskTone}`}>{row.risk}</span>
          </span>
        </span>
      ))}
    </span>
  );
}

export function AppearanceTab({ entries, send }: SetupProps) {
  const cfg = useMemo(() => appearanceOf(entries), [entries]);
  const previewStyle = useMemo(() => appearanceCssVars(cfg, 'compact') as React.CSSProperties, [cfg]);

  const update = (patch: Partial<WorksheetAppearance>) => {
    send(setAppearanceAction({ ...cfg, ...patch }));
  };

  return (
    <div className="appearance-setup">
      <SettingsGroup title="Presets">
        <div className="appearance-presets" role="group" aria-label="Worksheet look-and-feel presets">
          {APPEARANCE_PRESETS.map((preset) => {
            const active =
              cfg.fontFamily === preset.values.fontFamily &&
              cfg.fontSizePx === preset.values.fontSizePx &&
              cfg.headerBg === preset.values.headerBg &&
              cfg.zebraEnabled === preset.values.zebraEnabled &&
              cfg.badgeStyle === preset.values.badgeStyle &&
              cfg.gridLines === preset.values.gridLines;
            return (
              <button
                key={preset.id}
                type="button"
                className={`appearance-preset-card${active ? ' active' : ''}`}
                aria-pressed={active}
                onClick={() => update(preset.values)}
              >
                <PresetThumbnail appearance={preset.values} />
                <strong>{preset.name}</strong>
                <span className="preset-summary">{preset.summary}</span>
              </button>
            );
          })}
        </div>
        {!isDefaultAppearance(cfg) && (
          <div className="appearance-reset-row">
            <Button kind="subtle" onClick={() => update(DEFAULT_APPEARANCE)}>
              Reset to Hazwright defaults
            </Button>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="Live worksheet preview">
        <div
          className="appearance-preview-frame"
          style={previewStyle}
          data-badge-style={cfg.badgeStyle}
          data-grid-lines={cfg.gridLines}
          data-zebra={cfg.zebraEnabled ? 'on' : 'off'}
          aria-label="Live worksheet appearance preview"
        >
          <table className="sheet appearance-preview-table">
            <thead>
              <tr>
                <th>No.</th>
                <th>Cause</th>
                <th>Consequence</th>
                <th>Risk</th>
                <th>Safeguards</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>1.1.1</td>
                <td>Level transmitter LT-101 reads low, LV-101 closes</td>
                <td>Drum V-101 overfills and liquid carries over to K-101</td>
                <td>
                  <span className="preview-risk-badge" style={{ background: '#fed7aa', color: '#7c2d12', borderColor: '#f97316' }}>
                    4D High
                  </span>
                </td>
                <td>LAH-102 alarm · LSHH-103 independent trip</td>
              </tr>
              <tr className="preview-zebra-row">
                <td>1.1.2</td>
                <td>Outlet valve LV-101 fails closed</td>
                <td>Relief valve PSV-101 lifts to flare header</td>
                <td>
                  <span className="preview-risk-badge" style={{ background: '#fef3c7', color: '#78350f', borderColor: '#eab308' }}>
                    3C Medium
                  </span>
                </td>
                <td>PSV-101 relief valve sized for blocked outlet</td>
              </tr>
            </tbody>
          </table>
        </div>
      </SettingsGroup>

      <SettingsGroup title="Typography & spacing">
        <SettingsCard title="Font family" about="Choose an offline font family for HAZOP and LOPA cells.">
          <select
            aria-label="Worksheet font family"
            value={cfg.fontFamily}
            onChange={(e) => update({ fontFamily: e.target.value as SheetFontId })}
          >
            {(Object.entries(FONT_STACKS) as [SheetFontId, { label: string }][]).map(([id, info]) => (
              <option key={id} value={id}>
                {info.label}
              </option>
            ))}
          </select>
        </SettingsCard>
        <SettingsCard title="Text size & line spacing" about="Base size for Compact mode; Comfortable mode adds +1px automatically.">
          <div className="appearance-inline-controls">
            <label>
              <span>Text size ({cfg.fontSizePx}px)</span>
              <input
                type="range"
                min={11}
                max={18}
                step={1}
                aria-label="Worksheet text size"
                value={cfg.fontSizePx}
                onChange={(e) => update({ fontSizePx: Number(e.target.value) })}
              />
            </label>
            <label>
              <span>Line height ({cfg.lineHeight.toFixed(2)})</span>
              <input
                type="range"
                min={1.2}
                max={1.7}
                step={0.05}
                aria-label="Worksheet line height"
                value={cfg.lineHeight}
                onChange={(e) => update({ lineHeight: Number(e.target.value) })}
              />
            </label>
          </div>
        </SettingsCard>
        <SettingsCard title="Row padding & height" about="Adjust breathing room inside every worksheet cell.">
          <div className="appearance-inline-controls">
            <label>
              <span>Vertical pad ({cfg.cellPadY}px)</span>
              <input
                type="range"
                min={2}
                max={14}
                step={1}
                aria-label="Cell vertical padding"
                value={cfg.cellPadY}
                onChange={(e) => update({ cellPadY: Number(e.target.value) })}
              />
            </label>
            <label>
              <span>Horizontal pad ({cfg.cellPadX}px)</span>
              <input
                type="range"
                min={4}
                max={16}
                step={1}
                aria-label="Cell horizontal padding"
                value={cfg.cellPadX}
                onChange={(e) => update({ cellPadX: Number(e.target.value) })}
              />
            </label>
            <label>
              <span>Min row height ({cfg.rowMinHeight}px)</span>
              <input
                type="range"
                min={24}
                max={52}
                step={2}
                aria-label="Minimum row height"
                value={cfg.rowMinHeight}
                onChange={(e) => update({ rowMinHeight: Number(e.target.value) })}
              />
            </label>
          </div>
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="Colors, grid lines & badges">
        <SettingsCard title="Header & zebra striping" about="Tint the column headers and optionally alternate cause rows for easy scanning.">
          <div className="appearance-color-row">
            <label>
              <span>Header tint</span>
              <input
                type="color"
                aria-label="Header background color"
                value={cfg.headerBg}
                onChange={(e) => update({ headerBg: e.target.value })}
              />
            </label>
            <label className="tick">
              <input
                type="checkbox"
                aria-label="Enable zebra striping"
                checked={cfg.zebraEnabled}
                onChange={(e) => update({ zebraEnabled: e.target.checked })}
              />
              Zebra stripe rows
            </label>
            {cfg.zebraEnabled && (
              <label>
                <span>Stripe tint</span>
                <input
                  type="color"
                  aria-label="Zebra stripe color"
                  value={cfg.zebraBg}
                  onChange={(e) => update({ zebraBg: e.target.value })}
                />
              </label>
            )}
          </div>
        </SettingsCard>
        <SettingsCard title="Grid borders & accent color" about="Change the lines of the table and the colour of the cell you are in.">
          <div className="appearance-color-row">
            <label>
              <span>Grid border</span>
              <input
                type="color"
                aria-label="Grid border color"
                value={cfg.borderColor}
                onChange={(e) => update({ borderColor: e.target.value })}
              />
            </label>
            <label>
              <span>Accent color</span>
              <input
                type="color"
                aria-label="Accent highlight color"
                value={cfg.accentColor}
                onChange={(e) => update({ accentColor: e.target.value })}
              />
            </label>
            <label>
              <span>Grid lines</span>
              <select
                aria-label="Grid line style"
                value={cfg.gridLines}
                onChange={(e) => update({ gridLines: e.target.value as GridLineStyle })}
              >
                <option value="full">Full grid</option>
                <option value="horizontal">Horizontal lines only</option>
                <option value="minimal">Minimal dividers</option>
              </select>
            </label>
          </div>
        </SettingsCard>
        <SettingsCard title="Risk & status badge style" about="Choose how risk ranks and LOPA results look on the sheet.">
          <select
            aria-label="Badge style"
            value={cfg.badgeStyle}
            onChange={(e) => update({ badgeStyle: e.target.value as BadgeStyle })}
          >
            <option value="pill">Rounded pill</option>
            <option value="square">Crisp square</option>
            <option value="outline">High-contrast outline</option>
          </select>
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup title="Recommendations">
        <SettingsCard title="Owner and due date on the sheet" about="A small line under each recommendation. Click it to fill them in.">
          <label className="tick">
            <input
              type="checkbox"
              checked={!cfg.hideRecTracking}
              onChange={(e) => update({ hideRecTracking: !e.target.checked })}
            />
            Show under each recommendation
          </label>
        </SettingsCard>
      </SettingsGroup>
    </div>
  );
}

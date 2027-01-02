// Worksheet look-and-feel customization stored in setup:appearance (Gate 5 A22).
import type { Density } from './density';
import type { Entries, Entry } from '../study/model';

export const APPEARANCE_ID = 'setup:appearance';
export const APPEARANCE_SECTION = 'appearance' as const;

export type SheetFontId = 'system' | 'plex' | 'clean' | 'serif' | 'mono';
export type BadgeStyle = 'pill' | 'square' | 'outline';
export type GridLineStyle = 'full' | 'horizontal' | 'minimal';

export type WorksheetAppearance = {
  fontFamily: SheetFontId;
  fontSizePx: number;
  lineHeight: number;
  cellPadY: number;
  cellPadX: number;
  rowMinHeight: number;
  headerBg: string;
  zebraEnabled: boolean;
  zebraBg: string;
  borderColor: string;
  accentColor: string;
  badgeStyle: BadgeStyle;
  gridLines: GridLineStyle;
  /** Leaves out the owner and due date under each recommendation. Kept when a preset is chosen. */
  hideRecTracking?: boolean;
};

export const FONT_STACKS: Record<SheetFontId, { label: string; stack: string }> = {
  system: {
    label: 'System UI (Segoe UI / IBM Plex)',
    stack: "'Segoe UI Variable Text', 'IBM Plex Sans', system-ui, sans-serif",
  },
  plex: {
    label: 'IBM Plex Sans (Technical)',
    stack: "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif",
  },
  clean: {
    label: 'Classic Sans (Arial / Helvetica)',
    stack: "Arial, 'Helvetica Neue', Helvetica, sans-serif",
  },
  serif: {
    label: 'Editorial Serif (Georgia)',
    stack: "Georgia, 'Cambria', 'Times New Roman', serif",
  },
  mono: {
    label: 'Monospace (Cascadia / Consolas)',
    stack: "ui-monospace, 'Cascadia Code', Consolas, 'Liberation Mono', monospace",
  },
};

export const DEFAULT_APPEARANCE: WorksheetAppearance = {
  fontFamily: 'system',
  fontSizePx: 13,
  lineHeight: 1.35,
  cellPadY: 4,
  cellPadX: 8,
  rowMinHeight: 28,
  headerBg: '#f6f8fb',
  zebraEnabled: false,
  zebraBg: '#f8fafc',
  borderColor: '#dde4ed',
  accentColor: '#0f6cbd',
  badgeStyle: 'pill',
  gridLines: 'full',
};

export type AppearancePreset = {
  id: string;
  name: string;
  summary: string;
  values: WorksheetAppearance;
};

export const APPEARANCE_PRESETS: readonly AppearancePreset[] = [
  {
    id: 'classic',
    name: 'Hazwright Classic',
    summary: 'Balanced Fluent light workspace with crisp hairlines.',
    values: DEFAULT_APPEARANCE,
  },
  {
    id: 'high-contrast',
    name: 'High-Contrast Scribe',
    summary: 'Larger 14px type, subtle zebra rows, and high-visibility borders.',
    values: {
      ...DEFAULT_APPEARANCE,
      fontFamily: 'plex',
      fontSizePx: 14,
      lineHeight: 1.45,
      cellPadY: 6,
      cellPadX: 10,
      rowMinHeight: 34,
      headerBg: '#e2e8f0',
      zebraEnabled: true,
      zebraBg: '#f1f5f9',
      borderColor: '#94a3b8',
      accentColor: '#0369a1',
      badgeStyle: 'square',
      gridLines: 'full',
    },
  },
  {
    id: 'spreadsheet',
    name: 'Compact Spreadsheet',
    summary: 'Dense 12px rows for rapid scribing on small laptop screens.',
    values: {
      ...DEFAULT_APPEARANCE,
      fontFamily: 'clean',
      fontSizePx: 12,
      lineHeight: 1.28,
      cellPadY: 2,
      cellPadX: 6,
      rowMinHeight: 24,
      headerBg: '#eef2f6',
      zebraEnabled: true,
      zebraBg: '#f8fafc',
      borderColor: '#cbd5e1',
      accentColor: '#1d4ed8',
      badgeStyle: 'square',
      gridLines: 'full',
    },
  },
  {
    id: 'warm-paper',
    name: 'Warm Paper',
    summary: 'Soft low-glare neutral tint with generous line height for long workshops.',
    values: {
      ...DEFAULT_APPEARANCE,
      fontFamily: 'serif',
      fontSizePx: 14,
      lineHeight: 1.5,
      cellPadY: 6,
      cellPadX: 10,
      rowMinHeight: 34,
      headerBg: '#f5efe6',
      zebraEnabled: true,
      zebraBg: '#faf7f2',
      borderColor: '#e2d9cb',
      accentColor: '#9a3412',
      badgeStyle: 'outline',
      gridLines: 'horizontal',
    },
  },
];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const clamp = (n: unknown, min: number, max: number, fallback: number): number => {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  return Math.max(min, Math.min(max, v));
};
const hex = (v: unknown, fallback: string): string => (typeof v === 'string' && HEX_RE.test(v.trim()) ? v.trim().toLowerCase() : fallback);

export function parseAppearance(raw: string | undefined): WorksheetAppearance {
  if (!raw) return DEFAULT_APPEARANCE;
  try {
    const p = JSON.parse(raw) as Partial<WorksheetAppearance>;
    if (!p || typeof p !== 'object') return DEFAULT_APPEARANCE;
    const fontFamily: SheetFontId =
      p.fontFamily === 'plex' || p.fontFamily === 'clean' || p.fontFamily === 'serif' || p.fontFamily === 'mono'
        ? p.fontFamily
        : 'system';
    const badgeStyle: BadgeStyle = p.badgeStyle === 'square' || p.badgeStyle === 'outline' ? p.badgeStyle : 'pill';
    const gridLines: GridLineStyle = p.gridLines === 'horizontal' || p.gridLines === 'minimal' ? p.gridLines : 'full';
    return {
      fontFamily,
      fontSizePx: Math.round(clamp(p.fontSizePx, 11, 18, DEFAULT_APPEARANCE.fontSizePx)),
      lineHeight: Math.round(clamp(p.lineHeight, 1.15, 1.8, DEFAULT_APPEARANCE.lineHeight) * 100) / 100,
      cellPadY: Math.round(clamp(p.cellPadY, 2, 16, DEFAULT_APPEARANCE.cellPadY)),
      cellPadX: Math.round(clamp(p.cellPadX, 4, 20, DEFAULT_APPEARANCE.cellPadX)),
      rowMinHeight: Math.round(clamp(p.rowMinHeight, 22, 60, DEFAULT_APPEARANCE.rowMinHeight)),
      headerBg: hex(p.headerBg, DEFAULT_APPEARANCE.headerBg),
      zebraEnabled: Boolean(p.zebraEnabled),
      zebraBg: hex(p.zebraBg, DEFAULT_APPEARANCE.zebraBg),
      borderColor: hex(p.borderColor, DEFAULT_APPEARANCE.borderColor),
      accentColor: hex(p.accentColor, DEFAULT_APPEARANCE.accentColor),
      badgeStyle,
      gridLines,
      ...(p.hideRecTracking === true ? { hideRecTracking: true } : {}),
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

const cache = new WeakMap<Entry, WorksheetAppearance>();

export function appearanceOf(entries: Entries): WorksheetAppearance {
  const e = entries.get(APPEARANCE_ID);
  if (!e) return DEFAULT_APPEARANCE;
  let parsed = cache.get(e);
  if (!parsed) {
    parsed = parseAppearance(e.detail);
    cache.set(e, parsed);
  }
  return parsed;
}

export const setAppearanceAction = (appearance: WorksheetAppearance) => ({
  do: 'setSection' as const,
  section: APPEARANCE_SECTION,
  json: JSON.stringify(appearance),
});

export function isDefaultAppearance(a: WorksheetAppearance): boolean {
  return (
    a.fontFamily === DEFAULT_APPEARANCE.fontFamily &&
    a.fontSizePx === DEFAULT_APPEARANCE.fontSizePx &&
    a.lineHeight === DEFAULT_APPEARANCE.lineHeight &&
    a.cellPadY === DEFAULT_APPEARANCE.cellPadY &&
    a.cellPadX === DEFAULT_APPEARANCE.cellPadX &&
    a.rowMinHeight === DEFAULT_APPEARANCE.rowMinHeight &&
    a.headerBg === DEFAULT_APPEARANCE.headerBg &&
    a.zebraEnabled === DEFAULT_APPEARANCE.zebraEnabled &&
    a.zebraBg === DEFAULT_APPEARANCE.zebraBg &&
    a.borderColor === DEFAULT_APPEARANCE.borderColor &&
    a.accentColor === DEFAULT_APPEARANCE.accentColor &&
    a.badgeStyle === DEFAULT_APPEARANCE.badgeStyle &&
    a.gridLines === DEFAULT_APPEARANCE.gridLines
  );
}

/**
 * Computes CSS custom properties for the worksheet without touching top-bar control height (`--hw-control-h`).
 * Comfortable density adds a gentle +1px font and +3px vertical padding boost on top of the chosen base.
 */
export function appearanceCssVars(a: WorksheetAppearance, density: Density = 'compact'): Record<string, string> {
  const boostFont = density === 'comfortable' ? 1 : 0;
  const boostPadY = density === 'comfortable' ? 3 : 0;
  const boostRow = density === 'comfortable' ? 6 : 0;
  return {
    '--hw-sheet-font': FONT_STACKS[a.fontFamily].stack,
    '--hw-cell-font': `${a.fontSizePx + boostFont}px`,
    '--hw-cell-line': String(density === 'comfortable' ? Math.min(1.85, Math.round((a.lineHeight + 0.08) * 100) / 100) : a.lineHeight),
    '--hw-cell-pad': `${a.cellPadY + boostPadY}px ${a.cellPadX}px`,
    '--hw-row-min': `${a.rowMinHeight + boostRow}px`,
    '--hw-sheet-header-bg': a.headerBg,
    '--hw-sheet-zebra-bg': a.zebraEnabled ? a.zebraBg : 'transparent',
    '--hw-sheet-border': a.borderColor,
    '--hw-accent': a.accentColor,
    '--hw-focus': a.accentColor,
  };
}

/** Applies worksheet appearance CSS variables and data attributes onto the document root element. */
export function applyAppearanceToDocument(a: WorksheetAppearance, density: Density, root: HTMLElement = document.documentElement): void {
  const vars = appearanceCssVars(a, density);
  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
  root.dataset.badgeStyle = a.badgeStyle;
  root.dataset.gridLines = a.gridLines;
  root.dataset.zebra = a.zebraEnabled ? 'on' : 'off';
}

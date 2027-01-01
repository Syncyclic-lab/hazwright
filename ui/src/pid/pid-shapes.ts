// What each markup, link and pin looks like, as plain lines, paths, circles and labels.
// The screen (pid-tiled-canvas.tsx) and the report (reports/pid-paint.ts) both draw these
// shapes, so a drawing looks the same in both. Change how a markup looks here, not there.
import { buildRevisionCloudPath, denormalizePoint, type PidMarkup, type PidPhaPin, type PidQuickLink } from './pid-studio';
import { linetypeDashArray, type PageSize } from './pid-tiled';

export type Point = { x: number; y: number };
/** A soft edge. Only the screen draws it: on paper it would be a smudge. */
type Shadow = { color: string; blur: number; y?: number; opacity?: number };
type Common = { opacity?: number; shadow?: Shadow; /** Width that can be clicked; 0 when it cannot be. */ hit?: number };

export type PidShape =
  | (Common & { shape: 'line'; points: Point[]; stroke: string; width: number; dash?: number[]; closed?: boolean; fill?: string })
  | (Common & { shape: 'path'; data: string; stroke?: string; width?: number; fill?: string })
  | (Common & { shape: 'circle'; x: number; y: number; radius: number; fill?: string; stroke?: string; width?: number; dash?: number[] })
  /** A box round its words, centred on a point. */
  | (Common & { shape: 'label'; x: number; y: number; text: string; fontSize: number; color: string; padding: number; fill: string; stroke: string; width: number; radius: number })
  /** Bare words, centred on a point. */
  | (Common & { shape: 'text'; x: number; y: number; text: string; fontSize: number; color: string; boxWidth: number });

/** How the screen sets an item apart. The report leaves all of these out. */
export type Emphasis = { selected?: boolean; active?: boolean; draft?: boolean };

export const PID_FONT = 'IBM Plex Sans, Segoe UI, sans-serif';
const SELECTED = '#0f6cbd';

/** Width and height of the page in pixels at one zoom. */
export const pagePixels = (page: PageSize, zoom: number) =>
  [Math.max(1, Math.round(page.width * zoom)), Math.max(1, Math.round(page.height * zoom))] as const;

/** Labels keep one size on screen at any zoom, so the report and the Room view draw a page as it looks when it is fitted to a window this big. */
const WINDOW = { width: 1100, height: 850 };
export const fittedZoom = (page: PageSize): number => Math.min(1, WINDOW.width / page.width, WINDOW.height / page.height);

/** An arrow head with its point at `tip`, on a line that comes from `from`. */
function arrowHead(from: Point, tip: Point, length: number, width: number): Point[] {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x), cos = Math.cos(angle), sin = Math.sin(angle);
  const at = (along: number, across: number) => ({ x: tip.x + along * cos - across * sin, y: tip.y + along * sin + across * cos });
  return [tip, at(-length, width / 2), at(-length, -width / 2)];
}

/** The shapes of one markup on a page `w` by `h` pixels. Empty when there is nothing to see. */
export function markupShapes(m: PidMarkup, w: number, h: number, zoom: number, { selected = false, active = false, draft = false }: Emphasis = {}): PidShape[] {
  const pts = m.points.map((p) => denormalizePoint(p, w, h)), first = pts[0], last = pts[pts.length - 1];
  if (!first || !last) return [];
  const raised = selected || active, glow = selected ? SELECTED : active ? m.color : undefined;
  const shadow = (blur: number, opacity?: number): Shadow | undefined => (glow ? { color: glow, blur, opacity } : undefined);

  switch (m.kind) {
    case 'node-highlight': {
      if (pts.length < 2) return [];
      const base = (m.strokeWidth ?? 14) * zoom, width = active ? base + Math.max(3, 2 * zoom) : base;
      return [
        ...(raised && !draft ? [{ shape: 'line', points: pts, stroke: selected ? SELECTED : m.color, width: width + 6, opacity: selected ? 0.35 : 0.22, hit: 0 } as const] : []),
        { shape: 'line', points: pts, stroke: m.color, width, opacity: active ? 0.56 : 0.38, dash: linetypeDashArray(m.linetype, zoom), hit: Math.max(18, width), shadow: shadow(selected ? 10 : 12, 0.8) },
      ];
    }
    case 'flow-arrow': {
      if (pts.length < 2) return [];
      const scale = Math.max(0.8, zoom), width = ((m.strokeWidth ?? 3) + (active ? 1 : 0)) * scale;
      return [
        { shape: 'line', points: [first, last], stroke: m.color, width, hit: 16, shadow: shadow(8, 0.85) },
        { shape: 'line', points: arrowHead(first, last, 12 * scale, 10 * scale), closed: true, fill: m.color, stroke: m.color, width, hit: 16 },
      ];
    }
    case 'cloud': {
      const data = buildRevisionCloudPath(m.points, w, h);
      return data
        ? [
            { shape: 'path', data, fill: m.color, opacity: 0.08, hit: 0 },
            { shape: 'path', data, stroke: m.color, width: active ? 3 : 2.2, hit: 14, shadow: shadow(8) },
          ]
        : [];
    }
    case 'callout':
      if (pts.length < 2) return [];
      return [
        { shape: 'line', points: [first, last], stroke: m.color, width: active ? 2.6 : 2, hit: 12 },
        { shape: 'circle', x: first.x, y: first.y, radius: 3.5, fill: m.color },
        {
          shape: 'label', x: last.x, y: last.y, text: m.text || (draft ? 'Note…' : 'Note'), fontSize: 12, color: '#18212d', padding: 6,
          fill: '#ffffff', stroke: selected ? SELECTED : m.color, width: raised ? 2.4 : 1.8, radius: 4,
          shadow: { color: glow ?? 'rgba(0,0,0,0.12)', blur: raised ? 8 : 4, y: 1 },
        },
      ];
    case 'tag':
      return [{
        shape: 'label', x: first.x, y: first.y, text: m.text || 'TAG', fontSize: 11, color: m.color, padding: 5,
        fill: '#fef3c7', stroke: selected ? SELECTED : m.color, width: raised ? 2.5 : 1.8, radius: 11, shadow: shadow(8),
      }];
  }
}

/** The badge of a link to another drawing. */
export function quickLinkShapes(link: PidQuickLink, w: number, h: number, { selected = false }: Emphasis = {}): PidShape[] {
  return [{
    shape: 'label', ...denormalizePoint(link, w, h), text: `↗ ${link.label}`, fontSize: 11, color: '#ffffff', padding: 6,
    fill: SELECTED, stroke: selected ? '#fde047' : '#ffffff', width: selected ? 2.5 : 1.5, radius: 10, shadow: { color: 'rgba(15,23,42,0.25)', blur: 6, y: 2 },
  }];
}

/** A cause or consequence pin: a filled circle with its label inside. */
export function pinShapes(pin: PidPhaPin, w: number, h: number, { selected = false, active = false }: Emphasis = {}): PidShape[] {
  const at = denormalizePoint(pin, w, h);
  return [
    ...(active || selected ? [{ shape: 'circle', ...at, radius: 19, stroke: selected ? SELECTED : '#f59e0b', width: 2, dash: selected ? undefined : [4, 3], hit: 0 } as const] : []),
    {
      shape: 'circle', ...at, radius: 14, fill: pin.pinMode === 'cause' ? '#b45309' : '#881337',
      stroke: selected ? SELECTED : '#ffffff', width: selected ? 3 : 2, shadow: { color: 'rgba(15,23,42,0.28)', blur: 6, y: 2 },
    },
    { shape: 'text', ...at, text: pin.label, fontSize: 10, color: '#ffffff', boxWidth: 28, hit: 0 },
  ];
}

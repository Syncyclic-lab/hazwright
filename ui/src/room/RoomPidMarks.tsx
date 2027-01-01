// The marks over a P&ID in the Room view. What they look like is decided in
// pid/pid-shapes.ts, which the Studio and the report draw from too.
import { fittedZoom, markupShapes, pagePixels, PID_FONT, pinShapes, type PidShape } from '../pid/pid-shapes';
import type { PidMarkup, PidPhaPin } from '../pid/pid-studio';
import type { PageSize } from '../pid/pid-tiled';
import type { RoomPidContext } from '../study/model';

let pen: CanvasRenderingContext2D | null | undefined;

/** How wide bold words are. Without a canvas, as in a test, it is a fair guess. */
function wordsWidth(text: string, size: number): number {
  if (pen === undefined) pen = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!pen) return text.length * size * 0.6;
  pen.font = `bold ${size}px ${PID_FONT}`;
  return pen.measureText(text).width;
}

function Shape({ s }: { s: PidShape }) {
  const line = { strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  const words = { textAnchor: 'middle', dominantBaseline: 'central', fontFamily: PID_FONT, fontWeight: 700 } as const;
  switch (s.shape) {
    case 'line': {
      const points = s.points.map((p) => `${p.x},${p.y}`).join(' ');
      const look = { points, fill: s.fill ?? 'none', stroke: s.stroke, strokeWidth: s.width, strokeDasharray: s.dash?.join(' '), opacity: s.opacity, ...line };
      return s.closed ? <polygon {...look} /> : <polyline {...look} />;
    }
    case 'path':
      return <path d={s.data} fill={s.fill ?? 'none'} stroke={s.stroke} strokeWidth={s.width} opacity={s.opacity} {...line} />;
    case 'circle':
      return <circle cx={s.x} cy={s.y} r={s.radius} fill={s.fill ?? 'none'} stroke={s.stroke} strokeWidth={s.width} strokeDasharray={s.dash?.join(' ')} opacity={s.opacity} />;
    case 'label': {
      const w = wordsWidth(s.text, s.fontSize) + s.padding * 2, h = s.fontSize + s.padding * 2;
      return (
        <g opacity={s.opacity}>
          <rect x={s.x - w / 2} y={s.y - h / 2} width={w} height={h} rx={Math.min(s.radius, h / 2)} fill={s.fill} stroke={s.stroke} strokeWidth={s.width} />
          <text x={s.x} y={s.y} fontSize={s.fontSize} fill={s.color} {...words}>
            {s.text}
          </text>
        </g>
      );
    }
    case 'text':
      return (
        <text x={s.x} y={s.y} fontSize={s.fontSize} fill={s.color} opacity={s.opacity} {...words}>
          {s.text}
        </text>
      );
  }
}

type Props = {
  context: RoomPidContext;
  docId: string;
  page: number;
  /** The page in points, and how many pixels the drawing shows for each. */
  size: PageSize;
  zoom: number;
};

/** The marks of one page, laid over its picture. The node and the cause in discussion stand out. */
export function RoomPidMarks({ context, docId, page, size, zoom }: Props) {
  // Labels are never smaller than in the Studio, and on a big projector they grow with the page.
  const at = Math.min(zoom, fittedZoom(size)), [w, h] = pagePixels(size, at);
  const here = (m: { docId: string; page: number }) => m.docId === docId && m.page === page;
  const markups = context.markups.filter((m) => here(m) && m.visible !== false && context.layers[m.layer] !== false);
  return (
    <svg
      className="room-pid-overlay"
      viewBox={`0 0 ${w} ${h}`}
      width="100%"
      height="100%"
      preserveAspectRatio="none"
      aria-label="P&ID markups and node highlights"
    >
      {markups.map((m) => (
        <g key={m.id}>
          {markupShapes(m as PidMarkup, w, h, at, { active: Boolean(m.nodeId && m.nodeId === context.activeNodeId) }).map((s, i) => (
            <Shape key={i} s={s} />
          ))}
        </g>
      ))}
      {context.pins.filter(here).map((p) => {
        const current = p.scenarioId === context.activeScenarioId;
        return (
          <g key={p.id} className={current ? 'pid-pin is-current' : 'pid-pin'}>
            {pinShapes(p as PidPhaPin, w, h, { active: current }).map((s, i) => (
              <Shape key={i} s={s} />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

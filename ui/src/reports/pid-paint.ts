// Draws the marks of one P&ID page for the report. What they look like is decided in
// pid/pid-shapes.ts, which the screen draws from too.
import { markupShapes, pagePixels, PID_FONT, pinShapes, quickLinkShapes, type PidShape } from '../pid/pid-shapes';
import type { PidMarkup, PidPhaPin, PidQuickLink } from '../pid/pid-studio';
import type { PageSize } from '../pid/pid-tiled';

export type PageMarks = { markups: PidMarkup[]; quickLinks: PidQuickLink[]; pins: PidPhaPin[] };

/** Labels keep one size on screen at any zoom, so the report draws the page as it looks when it is fitted to a window this big. */
const WINDOW = { width: 1100, height: 850 };
export const reportZoom = (page: PageSize): number => Math.min(1, WINDOW.width / page.width, WINDOW.height / page.height);

export function marksShapes(marks: PageMarks, w: number, h: number, zoom: number): PidShape[] {
  return [
    ...marks.markups.flatMap((m) => markupShapes(m, w, h, zoom)),
    ...marks.quickLinks.flatMap((q) => quickLinkShapes(q, w, h)),
    ...marks.pins.flatMap((p) => pinShapes(p, w, h)),
  ];
}

function paintShape(ctx: CanvasRenderingContext2D, s: PidShape) {
  ctx.save();
  ctx.globalAlpha = s.opacity ?? 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const fill = (colour: string | undefined, path?: Path2D) => {
    if (!colour) return;
    ctx.fillStyle = colour;
    if (path) ctx.fill(path);
    else ctx.fill();
  };
  const stroke = (colour: string | undefined, width: number | undefined, path?: Path2D) => {
    if (!colour || !width) return;
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    if (path) ctx.stroke(path);
    else ctx.stroke();
  };
  const words = (text: string, x: number, y: number, size: number, colour: string, maxWidth?: number) => {
    ctx.fillStyle = colour;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + size * 0.05, maxWidth);
  };

  switch (s.shape) {
    case 'line':
      ctx.setLineDash(s.dash ?? []);
      ctx.beginPath();
      s.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (s.closed) ctx.closePath();
      fill(s.fill);
      stroke(s.stroke, s.width);
      break;
    case 'path': {
      const path = new Path2D(s.data);
      fill(s.fill, path);
      stroke(s.stroke, s.width, path);
      break;
    }
    case 'circle':
      ctx.setLineDash(s.dash ?? []);
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
      fill(s.fill);
      stroke(s.stroke, s.width);
      break;
    case 'label': {
      ctx.font = `bold ${s.fontSize}px ${PID_FONT}`;
      const w = ctx.measureText(s.text).width + s.padding * 2, h = s.fontSize + s.padding * 2;
      ctx.beginPath();
      ctx.roundRect(s.x - w / 2, s.y - h / 2, w, h, Math.min(s.radius, h / 2));
      fill(s.fill);
      stroke(s.stroke, s.width);
      words(s.text, s.x, s.y, s.fontSize, s.color);
      break;
    }
    case 'text':
      ctx.font = `bold ${s.fontSize}px ${PID_FONT}`;
      words(s.text, s.x, s.y, s.fontSize, s.color, s.boxWidth);
      break;
  }
  ctx.restore();
}

/** Paints the marks over a page already drawn on a canvas `width` by `height`. `page` is its size in points. */
export function paintMarks(ctx: CanvasRenderingContext2D, marks: PageMarks, page: PageSize, width: number, height: number) {
  const zoom = reportZoom(page), [w, h] = pagePixels(page, zoom);
  ctx.save();
  ctx.scale(width / w, height / h);
  for (const s of marksShapes(marks, w, h, zoom)) paintShape(ctx, s);
  ctx.restore();
}

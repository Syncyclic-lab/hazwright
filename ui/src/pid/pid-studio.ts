import { newId } from '../study/columns';
import type { Entries, Entry, Index } from '../study/model';
import { applyDrawingEdit, normalizeDrawings, type Drawing, type DrawingEdit } from './pid-drawings';
import { causeWording, locate, walkScenarios, type ScenarioSlot } from '../study/study-walk';

export const PID_ID = 'setup:pid';
export const MAX_INLINE_PDF_BYTES = 4 * 1024 * 1024;
export const NODE_COLORS = [
  '#2563eb', '#f97316', '#16a34a', '#d946ef', '#06b6d4', '#eab308', '#7c3aed', '#84cc16',
  '#ec4899', '#0f766e', '#a16207', '#38bdf8', '#4338ca', '#fdba74', '#4d7c0f',
] as const;
export const NODE_LINETYPES = ['CONTINUOUS', 'DASHED', 'DOT', 'DASHDOT'] as const;
export type NodeLinetype = (typeof NODE_LINETYPES)[number];
export const NODE_MAX = 60;
export const REDLINE_COLOR = '#e0201b';
export const DEFAULT_FLOW_COLOR = '#0f6cbd';
export const DEFAULT_TAG_COLOR = '#92400e';
export const DEFAULT_NOTE_COLOR = '#7c3aed';

export type NodeStyle = { color: string; linetype: NodeLinetype };
export const nodeStyle = (n: number): NodeStyle => {
  const i = (Math.max(1, Math.floor(Number.isFinite(n) ? n : 1)) - 1) % NODE_MAX;
  return { color: NODE_COLORS[i % 15], linetype: NODE_LINETYPES[Math.floor(i / 15)] };
};
export const linetypeDash = (lt?: NodeLinetype): string | undefined =>
  lt === 'DASHED' ? '10 6' : lt === 'DOT' ? '2 6' : lt === 'DASHDOT' ? '10 4 2 4' : undefined;

export type MarkupTool = 'select' | 'pan' | 'node-highlight' | 'flow-arrow' | 'cloud' | 'callout' | 'tag' | 'pin-pha' | 'quick-link';
export type MarkupKind = 'node-highlight' | 'flow-arrow' | 'cloud' | 'callout' | 'tag';
export type MarkupLayer = 'nodes' | 'flow' | 'tags' | 'notes';
export type PinMode = 'cause' | 'consequence';
export type PidLayoutMode = 'full-pid' | 'split' | 'full-worksheet';

export const MARKUP_LAYERS: readonly MarkupLayer[] = ['nodes', 'flow', 'tags', 'notes'] as const;
export const LAYER_LABELS: Record<MarkupLayer, string> = { nodes: 'Nodes', flow: 'Flow', tags: 'Tags', notes: 'Notes and clouds' };
export const defaultLayerForKind = (k: MarkupKind): MarkupLayer =>
  k === 'node-highlight' ? 'nodes' : k === 'flow-arrow' ? 'flow' : k === 'tag' ? 'tags' : 'notes';

export type NormalizedPoint = { x: number; y: number };
export type PidDocument = {
  id: string; name: string; filePath?: string; assetId?: string; pageCount: number; dataBase64?: string; sizeBytes?: number;
  /** Page -> the drawing number on it, read from its title block or typed. */
  drawingNumbers?: Record<number, string>;
  /** What the register calls the pages without a number of their own, when the user changed it from the file name. */
  number?: string;
  /** Its drawings are in the saved register. Until then `drawingRegister` adds them. */
  listed?: true;
};
export type PidMarkup = {
  id: string; docId: string; page: number; kind: MarkupKind; nodeId?: string; color: string;
  linetype?: NodeLinetype; points: NormalizedPoint[]; text?: string; strokeWidth?: number; layer: MarkupLayer; visible?: boolean;
};
export type PidBookmark = { id: string; label: string; docId: string; page: number; x: number; y: number; zoom: number; nodeId?: string; notes?: string };
export type PidQuickLink = { id: string; docId: string; page: number; x: number; y: number; label: string; targetBookmarkId: string };
export type PidPhaPin = {
  id: string; docId: string; page: number; x: number; y: number; pinMode: PinMode;
  nodeId: string; deviationId: string; scenarioId: string; label: string;
};
export type PidStudioData = {
  version: 1; documents: PidDocument[]; markups: PidMarkup[]; bookmarks: PidBookmark[];
  quickLinks: PidQuickLink[]; pins: PidPhaPin[]; defaultPinMode: PinMode; layers: Record<MarkupLayer, boolean>;
  /** The drawing register (Drawings tab). Absent until first edited: read it with `drawingRegister`. */
  drawings?: Drawing[];
};
export type PidViewport = { docId: string; page: number; x: number; y: number; zoom: number };
export type PidNavHistory = { entries: PidViewport[]; index: number };

type Patch<T> = Partial<Omit<T, 'id'>>;
export type PidEdit =
  | { change: 'addDocument'; document: PidDocument }
  | { change: 'updateDocument'; id: string; patch: Patch<PidDocument> }
  | { change: 'removeDocument'; id: string }
  | { change: 'setDrawingNumber'; id: string; page: number; number: string }
  /** Numbers read from the pages: they fill blanks and never replace what was typed. */
  | { change: 'fillDrawingNumbers'; id: string; numbers: Record<number, string> }
  | { change: 'addMarkup'; markup: PidMarkup }
  | { change: 'updateMarkup'; id: string; patch: Patch<PidMarkup> }
  | { change: 'removeMarkup'; id: string }
  | { change: 'clearPageMarkups'; docId: string; page: number; layer?: MarkupLayer }
  | { change: 'addBookmark'; bookmark: PidBookmark }
  | { change: 'updateBookmark'; id: string; patch: Patch<PidBookmark> }
  | { change: 'removeBookmark'; id: string }
  | { change: 'addQuickLink'; quickLink: PidQuickLink }
  | { change: 'updateQuickLink'; id: string; patch: Patch<PidQuickLink> }
  | { change: 'removeQuickLink'; id: string }
  | { change: 'addPin'; pin: PidPhaPin }
  | { change: 'updatePin'; id: string; patch: Patch<PidPhaPin> }
  | { change: 'removePin'; id: string }
  | { change: 'setDefaultPinMode'; mode: PinMode }
  | { change: 'setLayerVisible'; layer: MarkupLayer; visible: boolean }
  | { change: 'toggleLayer'; layer: MarkupLayer }
  | { change: 'replaceAll'; data: PidStudioData }
  | { change: 'drawing'; edit: DrawingEdit };

export const DEFAULT_LAYERS: Record<MarkupLayer, boolean> = { nodes: true, flow: true, tags: true, notes: true };
export const emptyPidStudio = (): PidStudioData => ({
  version: 1, documents: [], markups: [], bookmarks: [], quickLinks: [], pins: [], defaultPinMode: 'cause', layers: { ...DEFAULT_LAYERS },
});

const EMPTY = emptyPidStudio();
const cache = new WeakMap<object, { detail: string; data: PidStudioData }>();

export function pidStudioOf(entries: Entries): PidStudioData {
  const entry: Entry | undefined = entries.get(PID_ID);
  if (!entry) return EMPTY;
  const hit = cache.get(entry);
  if (hit && hit.detail === entry.detail) return hit.data;
  const data = parsePidStudioJson(entry.detail);
  cache.set(entry, { detail: entry.detail, data });
  return data;
}

export function parsePidStudioJson(json: string): PidStudioData {
  if (!json) return emptyPidStudio();
  try {
    const r = JSON.parse(json) as Partial<PidStudioData>;
    if (!r || typeof r !== 'object') return emptyPidStudio();
    const a = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
    const drawings = normalizeDrawings(r.drawings);
    return {
      version: 1, documents: a(r.documents), markups: a(r.markups), bookmarks: a(r.bookmarks),
      quickLinks: a(r.quickLinks), pins: a(r.pins), defaultPinMode: r.defaultPinMode === 'consequence' ? 'consequence' : 'cause',
      layers: { ...DEFAULT_LAYERS, ...(r.layers && typeof r.layers === 'object' ? r.layers : {}) },
      ...(drawings ? { drawings } : {}),
    };
  } catch { return emptyPidStudio(); }
}

/** Returns true if a file path points to a UNC share or network URI that must never be auto-read (R1, N5). */
export function isNetworkPath(filePath: string | undefined | null): boolean {
  const p = (filePath ?? '').trim();
  if (!p) return false;
  if (/^(smb|http|https|ftp|file):\/\//i.test(p)) return true;
  const norm = p.replace(/\//g, '\\');
  return (
    norm.startsWith('\\\\') ||
    /^\\\\\?\\UNC\\/i.test(norm) ||
    /^\\\?\?\\UNC\\/i.test(norm)
  );
}

export const shouldInlinePdf = (sizeBytes: number, filePath?: string, maxBytes = MAX_INLINE_PDF_BYTES, assetId?: string): boolean =>
  !(assetId && assetId.trim()) && !(filePath && filePath.trim()) && sizeBytes > 0 && sizeBytes <= maxBytes;

export const sanitizePidStudioForSave = (data: PidStudioData, maxBytes = MAX_INLINE_PDF_BYTES): PidStudioData => ({
  ...data,
  documents: data.documents.map((d) => {
    if (!d.dataBase64 || shouldInlinePdf(d.sizeBytes ?? Math.floor((d.dataBase64.length * 3) / 4), d.filePath, maxBytes, d.assetId)) return d;
    const { dataBase64: _, ...rest } = d;
    return rest;
  }),
});

/** True when a stroke is only a slip of the mouse. A loop that ends where it began is not. */
export const isStrayStroke = (pts: readonly NormalizedPoint[]): boolean =>
  !pts.some((p) => Math.hypot(p.x - pts[0]!.x, p.y - pts[0]!.y) >= 0.006);

export const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
export const normalizePoint = (px: number, py: number, w: number, h: number): NormalizedPoint => ({ x: w > 0 ? clamp01(px / w) : 0, y: h > 0 ? clamp01(py / h) : 0 });
export const denormalizePoint = (p: NormalizedPoint, w: number, h: number) => ({ x: clamp01(p.x) * w, y: clamp01(p.y) * h });

const normPts = (pts: NormalizedPoint[]) => pts.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }));
const clampZ = (z: number) => (!Number.isFinite(z) || z <= 0 ? 1 : Math.max(0.25, Math.min(6, Math.round(z * 100) / 100)));
const clampP = (p: number) => Math.max(1, Math.floor(p));
const clampLoc = <T extends { page: number; x: number; y: number }>(it: T): T => ({ ...it, page: clampP(it.page), x: clamp01(it.x), y: clamp01(it.y) });
const rm = <T extends { id: string }>(arr: T[], id: string) => arr.filter((x) => x.id !== id);
const patchXY = <T extends { id: string; x: number; y: number }>(arr: T[], id: string, p: Partial<NoInfer<T>>): T[] =>
  arr.map((it) => (it.id !== id ? it : { ...it, ...p, x: p.x !== undefined ? clamp01(p.x) : it.x, y: p.y !== undefined ? clamp01(p.y) : it.y }));

export function applyPidEdit(d: PidStudioData, e: PidEdit): PidStudioData {
  switch (e.change) {
    case 'addDocument':
      return { ...d, documents: d.documents.some((x) => x.id === e.document.id) ? d.documents.map((x) => (x.id === e.document.id ? e.document : x)) : [...d.documents, e.document] };
    case 'updateDocument':
      return { ...d, documents: d.documents.map((x) => (x.id === e.id ? { ...x, ...e.patch } : x)) };
    case 'setDrawingNumber':
      return { ...d, documents: d.documents.map((x) => {
        if (x.id !== e.id) return x;
        const { [e.page]: _, ...rest } = x.drawingNumbers ?? {}, number = e.number.trim();
        return { ...x, drawingNumbers: number ? { ...rest, [e.page]: number } : rest };
      }) };
    case 'fillDrawingNumbers':
      return { ...d, documents: d.documents.map((x) => (x.id === e.id ? { ...x, drawingNumbers: { ...e.numbers, ...x.drawingNumbers } } : x)) };
    case 'removeDocument': {
      const bms = new Set(d.bookmarks.filter((b) => b.docId === e.id).map((b) => b.id));
      return {
        ...d, documents: rm(d.documents, e.id), markups: d.markups.filter((m) => m.docId !== e.id),
        bookmarks: d.bookmarks.filter((b) => b.docId !== e.id),
        quickLinks: d.quickLinks.filter((q) => q.docId !== e.id && !bms.has(q.targetBookmarkId)),
        pins: d.pins.filter((p) => p.docId !== e.id),
      };
    }
    case 'addMarkup':
      return { ...d, markups: [...d.markups, { ...e.markup, page: clampP(e.markup.page), points: normPts(e.markup.points), layer: e.markup.layer ?? defaultLayerForKind(e.markup.kind), visible: e.markup.visible ?? true }] };
    case 'updateMarkup':
      return { ...d, markups: d.markups.map((m) => (m.id !== e.id ? m : { ...m, ...e.patch, points: e.patch.points ? normPts(e.patch.points) : m.points })) };
    case 'removeMarkup':
      return { ...d, markups: rm(d.markups, e.id) };
    case 'clearPageMarkups':
      return { ...d, markups: d.markups.filter((m) => !(m.docId === e.docId && m.page === e.page && (!e.layer || m.layer === e.layer))) };
    case 'addBookmark':
      return { ...d, bookmarks: [...d.bookmarks, { ...clampLoc(e.bookmark), zoom: clampZ(e.bookmark.zoom) }] };
    case 'updateBookmark':
      return { ...d, bookmarks: patchXY(d.bookmarks, e.id, e.patch).map((b) => (b.id === e.id && e.patch.zoom !== undefined ? { ...b, zoom: clampZ(e.patch.zoom) } : b)) };
    case 'removeBookmark':
      return { ...d, bookmarks: rm(d.bookmarks, e.id), quickLinks: d.quickLinks.filter((q) => q.targetBookmarkId !== e.id) };
    case 'addQuickLink':
      return { ...d, quickLinks: [...d.quickLinks, clampLoc(e.quickLink)] };
    case 'updateQuickLink':
      return { ...d, quickLinks: patchXY(d.quickLinks, e.id, e.patch) };
    case 'removeQuickLink':
      return { ...d, quickLinks: rm(d.quickLinks, e.id) };
    case 'addPin':
      return { ...d, pins: [...d.pins, clampLoc(e.pin)] };
    case 'updatePin':
      return { ...d, pins: patchXY(d.pins, e.id, e.patch) };
    case 'removePin':
      return { ...d, pins: rm(d.pins, e.id) };
    case 'setDefaultPinMode':
      return { ...d, defaultPinMode: e.mode };
    case 'setLayerVisible':
      return { ...d, layers: { ...d.layers, [e.layer]: e.visible } };
    case 'toggleLayer':
      return { ...d, layers: { ...d.layers, [e.layer]: !d.layers[e.layer] } };
    case 'replaceAll':
      return e.data;
    case 'drawing':
      return { ...d, drawings: applyDrawingEdit(d.drawings ?? [], e.edit) };
  }
}

/** What to call a page: its drawing number, or "p.2" when it has none. */
export const pageLabel = (doc: Pick<PidDocument, 'drawingNumbers'> | undefined, page: number): string => doc?.drawingNumbers?.[page] || `p.${page}`;

export const MAX_NAV_HISTORY = 50;
export const emptyNavHistory = (init?: PidViewport): PidNavHistory => (init ? { entries: [init], index: 0 } : { entries: [], index: -1 });
export const canGoBack = (h: PidNavHistory): boolean => h.index > 0;
export const canGoForward = (h: PidNavHistory): boolean => h.index >= 0 && h.index < h.entries.length - 1;
export const currentViewport = (h: PidNavHistory): PidViewport | null => (h.index >= 0 && h.index < h.entries.length ? h.entries[h.index] : null);

export function pushJump(h: PidNavHistory, next: PidViewport): PidNavHistory {
  const n = { ...clampLoc(next), zoom: clampZ(next.zoom) }, c = currentViewport(h);
  if (c && c.docId === n.docId && c.page === n.page && Math.abs(c.x - n.x) < 0.005 && Math.abs(c.y - n.y) < 0.005 && Math.abs(c.zoom - n.zoom) < 0.01) return h;
  const entries = [...h.entries.slice(0, h.index + 1), n].slice(-MAX_NAV_HISTORY);
  return { entries, index: entries.length - 1 };
}

const stepNav = (h: PidNavHistory, ok: boolean, d: number) => (!ok ? { history: h, target: null } : { history: { ...h, index: h.index + d }, target: h.entries[h.index + d] });
export const goBack = (h: PidNavHistory) => stepNav(h, canGoBack(h), -1);
export const goForward = (h: PidNavHistory) => stepNav(h, canGoForward(h), 1);

export const markupsOnPage = (d: PidStudioData, docId: string, page: number, opts?: { includeHidden?: boolean }): PidMarkup[] =>
  d.markups.filter((m) => m.docId === docId && m.page === page && (opts?.includeHidden || (m.visible !== false && d.layers[m.layer] !== false)));
export const findBookmark = (d: PidStudioData, id: string) => d.bookmarks.find((b) => b.id === id);
export const bookmarkToViewport = (b: PidBookmark): PidViewport => ({ docId: b.docId, page: b.page, x: b.x, y: b.y, zoom: b.zoom });
export const quickLinksOnPage = (d: PidStudioData, docId: string, page: number) => d.quickLinks.filter((q) => q.docId === docId && q.page === page);
export const resolveQuickLink = (d: PidStudioData, id: string): PidViewport | null => {
  const q = d.quickLinks.find((x) => x.id === id), t = q ? findBookmark(d, q.targetBookmarkId) : undefined;
  return t ? bookmarkToViewport(t) : null;
};
export const pinsOnPage = (d: PidStudioData, docId: string, page: number) => d.pins.filter((p) => p.docId === docId && p.page === page);
export const pinsForNode = (d: PidStudioData, nodeId: string) => d.pins.filter((p) => p.nodeId === nodeId);
export const pinsForScenario = (d: PidStudioData, scenarioId: string) => d.pins.filter((p) => p.scenarioId === scenarioId);
export const pinToViewport = (p: PidPhaPin, zoom = 1.5): PidViewport => ({ docId: p.docId, page: p.page, x: p.x, y: p.y, zoom: clampZ(zoom) });
export const nextPinLabel = (pins: PidPhaPin[], m: PinMode) => `${m === 'cause' ? 'C' : 'Q'}-${pins.filter((p) => p.pinMode === m).length + 1}`;

/** A consequence a pin can point at: one scenario, read with its cause wording. */
export type PinTarget = {
  scenarioId: string; nodeId: string; deviationId: string; deviation: string;
  /** 1.1.1 or 1.1.1a. */
  ref: string; cause: string; consequence: string;
  causeId: string;
  /** 1.1.1: the cause's own number. */
  causeRef: string;
  /** "1.1.1a Level transmitter reads low → Drum overfills". */
  label: string;
};

/** "<ref> <cause> → <consequence>", as pin pickers and the pin list show a consequence. */
export const pinTargetLabel = (ref: string, cause: string, consequence: string): string =>
  `${ref ? `${ref} ` : ''}${cause.trim() || '(no cause)'} → ${consequence.trim() || '(no consequence)'}`;

const targetOf = (s: ScenarioSlot): PinTarget => ({
  scenarioId: s.scenario.id, nodeId: s.node.id, deviationId: s.deviation.id, deviation: s.deviation.text,
  ref: s.ref, cause: s.causeText, consequence: s.consequence, causeId: s.cause.id, causeRef: s.causeRef, label: pinTargetLabel(s.ref, s.causeText, s.consequence),
});

/** Every consequence of the study (or of one node) in worksheet order, one entry per scenario. */
export function pinTargets(entries: Entries, index: Index, nodeId?: string): PinTarget[] {
  const nodes = nodeId ? index.nodes.filter((n) => n.id === nodeId) : index.nodes;
  return walkScenarios(entries, index, nodes).map(targetOf);
}

/** What a new pin of one type can link to. A cause is listed once, and its pin goes on its first consequence. */
export function pinChoices(targets: readonly PinTarget[], mode: PinMode): { scenarioId: string; label: string }[] {
  if (mode === 'consequence') return targets.filter((t) => t.consequence.trim()).map((t) => ({ scenarioId: t.scenarioId, label: `${t.ref} ${t.consequence.trim()}` }));
  const seen = new Set<string>();
  return targets.filter((t) => !seen.has(t.causeId) && seen.add(t.causeId)).map((t) => ({ scenarioId: t.scenarioId, label: `${t.causeRef} ${t.cause.trim()}` }));
}

/** scenario id -> pin target, for labelling many pins at once. */
export const pinTargetMap = (entries: Entries, index: Index): Map<string, PinTarget> =>
  new Map(pinTargets(entries, index).map((t) => [t.scenarioId, t]));

/**
 * What a pin points at, for the pin list and selection bar. Uses the worksheet ref when the
 * scenario is numbered; otherwise (blank cause, unusual shape) reads the wording straight
 * from the records. `undefined` when the scenario was deleted.
 */
export function pinDescription(entries: Entries, pin: Pick<PidPhaPin, 'scenarioId'>, targets?: Map<string, PinTarget>): string | undefined {
  const t = targets?.get(pin.scenarioId);
  if (t) return t.label;
  const sc = entries.get(pin.scenarioId);
  if (!sc || (sc.kind !== 'scenario' && sc.kind !== 'cause')) return undefined;
  return pinTargetLabel('', causeWording(entries, sc), sc.kind === 'scenario' ? sc.detail : '');
}

/** The pin with its node and deviation read from where its scenario sits now (a consequence may have moved). */
export function livePin<P extends Pick<PidPhaPin, 'scenarioId' | 'nodeId' | 'deviationId'>>(entries: Entries, pin: P): P {
  const at = locate(entries, pin.scenarioId);
  if (!at || (at.node.id === pin.nodeId && at.deviation.id === pin.deviationId)) return pin;
  return { ...pin, nodeId: at.node.id, deviationId: at.deviation.id };
}

export const newPidDocument = (name: string, pageCount: number, extras?: Partial<PidDocument>): PidDocument => ({ id: newId(), name, pageCount: clampP(pageCount), ...extras });

export function buildRevisionCloudPath(points: NormalizedPoint[], width: number, height: number): string {
  if (points.length < 2) return '';
  const p0 = denormalizePoint(points[0], width, height), p1 = denormalizePoint(points[points.length - 1], width, height);
  const x0 = Math.min(p0.x, p1.x), x1 = Math.max(p0.x, p1.x), y0 = Math.min(p0.y, p1.y), y1 = Math.max(p0.y, p1.y), w = x1 - x0, h = y1 - y0;
  if (w < 4 || h < 4) return '';
  const arc = Math.max(12, Math.min(26, Math.min(w, h) / 3)), c = Math.max(2, Math.round(w / arc)), r = Math.max(2, Math.round(h / arc));
  const dx = w / c, dy = h / r, rx = (dx * 0.55).toFixed(1), ry = (dy * 0.55).toFixed(1), out = [`M ${x0.toFixed(1)} ${y0.toFixed(1)}`];
  const edges: [number, string, (i: number) => [number, number]][] = [
    [c, rx, (i) => [x0 + i * dx, y0]], [r, ry, (i) => [x1, y0 + i * dy]],
    [c, rx, (i) => [x1 - i * dx, y1]], [r, ry, (i) => [x0, y1 - i * dy]],
  ];
  for (const [n, rad, xy] of edges) for (let i = 1; i <= n; i++) { const [x, y] = xy(i); out.push(`A ${rad} ${rad} 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`); }
  return `${out.join(' ')} Z`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Computes zoom and centered pan so the entire P&ID page (width and height) fits inside the viewport. */
export function computeFitPage(
  pageSize: { width: number; height: number },
  vpSize: { width: number; height: number },
  margin = 32,
): { zoom: number; pan: { x: number; y: number } } {
  if (pageSize.width <= 0 || pageSize.height <= 0 || vpSize.width <= 0 || vpSize.height <= 0) {
    return { zoom: 1, pan: { x: 16, y: 16 } };
  }
  const availW = Math.max(120, vpSize.width - margin);
  const availH = Math.max(120, vpSize.height - margin);
  const raw = Math.min(availW / pageSize.width, availH / pageSize.height);
  const zoom = Math.max(0.25, Math.min(6, Math.floor(raw * 100) / 100));
  return {
    zoom,
    pan: {
      x: Math.round((vpSize.width - pageSize.width * zoom) / 2),
      y: Math.round((vpSize.height - pageSize.height * zoom) / 2),
    },
  };
}

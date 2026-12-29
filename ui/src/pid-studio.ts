// Pure logic for the P&ID PDF Studio, PHA Prep markups, bookmarks/quick-links,
// and P&ID-based PHA pins. No React and no Tauri, so every behavior is unit-testable.
// Stored in the study under the `setup:pid` entry (JSON in `entry.detail`).
import { newId } from './columns';
import type { Entries, Entry } from './model';

export const PID_ID = 'setup:pid';

/** Inline base64 PDFs larger than this are skipped when a local filePath is available. */
export const MAX_INLINE_PDF_BYTES = 4 * 1024 * 1024;

/**
 * High-contrast 15-color node highlight palette aligned with Syncyclic-lab/pid-editor.
 * Neighbouring node numbers contrast strongly; red (#e0201b) is reserved for redlines.
 */
export const NODE_COLORS = [
  '#2563eb', // blue
  '#f97316', // orange
  '#16a34a', // green
  '#d946ef', // magenta
  '#06b6d4', // cyan
  '#eab308', // yellow
  '#7c3aed', // purple
  '#84cc16', // lime
  '#ec4899', // pink
  '#0f766e', // dark teal
  '#a16207', // brown
  '#38bdf8', // sky
  '#4338ca', // indigo
  '#fdba74', // peach
  '#4d7c0f', // olive
] as const;

export const NODE_LINETYPES = ['CONTINUOUS', 'DASHED', 'DOT', 'DASHDOT'] as const;
export type NodeLinetype = (typeof NODE_LINETYPES)[number];
export const NODE_MAX = 60;

export const REDLINE_COLOR = '#e0201b';
export const DEFAULT_FLOW_COLOR = '#0f6cbd';
export const DEFAULT_TAG_COLOR = '#92400e';
export const DEFAULT_NOTE_COLOR = '#7c3aed';

export type NodeStyle = { color: string; linetype: NodeLinetype };

/** Default style of 1-based node number n: 15 colors x 4 linetypes = 60 unique styles. */
export function nodeStyle(n: number): NodeStyle {
  const safe = Math.max(1, Math.floor(Number.isFinite(n) ? n : 1));
  const i = (safe - 1) % NODE_MAX;
  return {
    color: NODE_COLORS[i % NODE_COLORS.length],
    linetype: NODE_LINETYPES[Math.floor(i / NODE_COLORS.length)],
  };
}

/** SVG stroke-dasharray pattern for a node linetype. */
export function linetypeDash(linetype?: NodeLinetype): string | undefined {
  switch (linetype) {
    case 'DASHED':
      return '10 6';
    case 'DOT':
      return '2 6';
    case 'DASHDOT':
      return '10 4 2 4';
    default:
      return undefined;
  }
}

export type MarkupTool =
  | 'select'
  | 'pan'
  | 'node-highlight'
  | 'flow-arrow'
  | 'cloud'
  | 'callout'
  | 'tag'
  | 'pin-pha'
  | 'quick-link';

export type MarkupKind = 'node-highlight' | 'flow-arrow' | 'cloud' | 'callout' | 'tag';
export type MarkupLayer = 'nodes' | 'flow' | 'tags' | 'notes';
export type PinMode = 'cause' | 'consequence';
export type PidLayoutMode = 'full-pid' | 'split' | 'full-worksheet';

export const MARKUP_LAYERS: readonly MarkupLayer[] = ['nodes', 'flow', 'tags', 'notes'] as const;

export const LAYER_LABELS: Record<MarkupLayer, string> = {
  nodes: 'Nodes',
  flow: 'Flow',
  tags: 'Tags',
  notes: 'Notes & Clouds',
};

export function defaultLayerForKind(kind: MarkupKind): MarkupLayer {
  switch (kind) {
    case 'node-highlight':
      return 'nodes';
    case 'flow-arrow':
      return 'flow';
    case 'tag':
      return 'tags';
    case 'cloud':
    case 'callout':
      return 'notes';
  }
}

/** Normalized 0..1 page coordinate so zoom/DPI changes never drift. */
export type NormalizedPoint = { x: number; y: number };

export type PidDocument = {
  id: string;
  name: string;
  filePath?: string;
  pageCount: number;
  /** Optional base64-encoded PDF for small embedded drawings when no filePath is set. */
  dataBase64?: string;
  sizeBytes?: number;
};

export type PidMarkup = {
  id: string;
  docId: string;
  page: number;
  kind: MarkupKind;
  nodeId?: string;
  color: string;
  linetype?: NodeLinetype;
  points: NormalizedPoint[];
  text?: string;
  strokeWidth?: number;
  layer: MarkupLayer;
  visible?: boolean;
};

export type PidBookmark = {
  id: string;
  label: string;
  docId: string;
  page: number;
  x: number;
  y: number;
  zoom: number;
  nodeId?: string;
  notes?: string;
};

export type PidQuickLink = {
  id: string;
  docId: string;
  page: number;
  x: number;
  y: number;
  label: string;
  targetBookmarkId: string;
};

export type PidPhaPin = {
  id: string;
  docId: string;
  page: number;
  x: number;
  y: number;
  pinMode: PinMode;
  nodeId: string;
  deviationId: string;
  scenarioId: string;
  label: string;
};

export type PidStudioData = {
  version: 1;
  documents: PidDocument[];
  markups: PidMarkup[];
  bookmarks: PidBookmark[];
  quickLinks: PidQuickLink[];
  pins: PidPhaPin[];
  defaultPinMode: PinMode;
  layers: Record<MarkupLayer, boolean>;
};

export type PidViewport = {
  docId: string;
  page: number;
  x: number;
  y: number;
  zoom: number;
};

export type PidNavHistory = {
  entries: PidViewport[];
  index: number;
};

export type PidEdit =
  | { change: 'addDocument'; document: PidDocument }
  | { change: 'updateDocument'; id: string; patch: Partial<Omit<PidDocument, 'id'>> }
  | { change: 'removeDocument'; id: string }
  | { change: 'addMarkup'; markup: PidMarkup }
  | { change: 'updateMarkup'; id: string; patch: Partial<Omit<PidMarkup, 'id'>> }
  | { change: 'removeMarkup'; id: string }
  | { change: 'clearPageMarkups'; docId: string; page: number; layer?: MarkupLayer }
  | { change: 'addBookmark'; bookmark: PidBookmark }
  | { change: 'updateBookmark'; id: string; patch: Partial<Omit<PidBookmark, 'id'>> }
  | { change: 'removeBookmark'; id: string }
  | { change: 'addQuickLink'; quickLink: PidQuickLink }
  | { change: 'updateQuickLink'; id: string; patch: Partial<Omit<PidQuickLink, 'id'>> }
  | { change: 'removeQuickLink'; id: string }
  | { change: 'addPin'; pin: PidPhaPin }
  | { change: 'updatePin'; id: string; patch: Partial<Omit<PidPhaPin, 'id'>> }
  | { change: 'removePin'; id: string }
  | { change: 'setDefaultPinMode'; mode: PinMode }
  | { change: 'setLayerVisible'; layer: MarkupLayer; visible: boolean }
  | { change: 'toggleLayer'; layer: MarkupLayer }
  | { change: 'replaceAll'; data: PidStudioData };

export const DEFAULT_LAYERS: Record<MarkupLayer, boolean> = {
  nodes: true,
  flow: true,
  tags: true,
  notes: true,
};

export function emptyPidStudio(): PidStudioData {
  return {
    version: 1,
    documents: [],
    markups: [],
    bookmarks: [],
    quickLinks: [],
    pins: [],
    defaultPinMode: 'cause',
    layers: { ...DEFAULT_LAYERS },
  };
}

const EMPTY: PidStudioData = emptyPidStudio();
const parsedCache = new WeakMap<Entry, PidStudioData>();

/** Read `setup:pid` from the study's entry map, cached per Entry object. */
export function pidStudioOf(entries: Entries): PidStudioData {
  const entry = entries.get(PID_ID);
  if (!entry) return EMPTY;
  let cached = parsedCache.get(entry);
  if (!cached) {
    cached = parsePidStudioJson(entry.detail);
    parsedCache.set(entry, cached);
  }
  return cached;
}

/** Parse serialized `setup:pid` JSON defensively with defaults for missing fields. */
export function parsePidStudioJson(json: string): PidStudioData {
  if (!json) return emptyPidStudio();
  try {
    const raw = JSON.parse(json) as Partial<PidStudioData>;
    if (!raw || typeof raw !== 'object') return emptyPidStudio();
    return {
      version: 1,
      documents: Array.isArray(raw.documents) ? raw.documents : [],
      markups: Array.isArray(raw.markups) ? raw.markups : [],
      bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks : [],
      quickLinks: Array.isArray(raw.quickLinks) ? raw.quickLinks : [],
      pins: Array.isArray(raw.pins) ? raw.pins : [],
      defaultPinMode: raw.defaultPinMode === 'consequence' ? 'consequence' : 'cause',
      layers: {
        ...DEFAULT_LAYERS,
        ...(raw.layers && typeof raw.layers === 'object' ? raw.layers : {}),
      },
    };
  } catch {
    return emptyPidStudio();
  }
}

/** Decide whether a PDF should be embedded as base64 in `setup:pid` (avoid bloating `.hazw`). */
export function shouldInlinePdf(sizeBytes: number, filePath?: string, maxBytes = MAX_INLINE_PDF_BYTES): boolean {
  if (filePath && filePath.trim().length > 0) return false;
  return sizeBytes > 0 && sizeBytes <= maxBytes;
}

/** Strip oversized inline base64 blobs before serializing to `setup:pid`. */
export function sanitizePidStudioForSave(data: PidStudioData, maxBytes = MAX_INLINE_PDF_BYTES): PidStudioData {
  return {
    ...data,
    documents: data.documents.map((doc) => {
      if (!doc.dataBase64) return doc;
      const estimatedBytes = doc.sizeBytes ?? Math.floor((doc.dataBase64.length * 3) / 4);
      if (shouldInlinePdf(estimatedBytes, doc.filePath, maxBytes)) return doc;
      const { dataBase64: _dropped, ...rest } = doc;
      return rest;
    }),
  };
}

// ---- Normalized coordinate helpers ----

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function normalizePoint(px: number, py: number, width: number, height: number): NormalizedPoint {
  return {
    x: width > 0 ? clamp01(px / width) : 0,
    y: height > 0 ? clamp01(py / height) : 0,
  };
}

export function denormalizePoint(point: NormalizedPoint, width: number, height: number): { x: number; y: number } {
  return {
    x: clamp01(point.x) * width,
    y: clamp01(point.y) * height,
  };
}

function normalizePoints(points: NormalizedPoint[]): NormalizedPoint[] {
  return points.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }));
}

function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return Math.max(0.25, Math.min(6, Math.round(zoom * 100) / 100));
}

// ---- Pure reducer ----

export function applyPidEdit(data: PidStudioData, edit: PidEdit): PidStudioData {
  switch (edit.change) {
    case 'addDocument': {
      const exists = data.documents.some((d) => d.id === edit.document.id);
      if (exists) {
        return {
          ...data,
          documents: data.documents.map((d) => (d.id === edit.document.id ? edit.document : d)),
        };
      }
      return { ...data, documents: [...data.documents, edit.document] };
    }

    case 'updateDocument':
      return {
        ...data,
        documents: data.documents.map((d) => (d.id === edit.id ? { ...d, ...edit.patch } : d)),
      };

    case 'removeDocument': {
      const removedBookmarkIds = new Set(data.bookmarks.filter((b) => b.docId === edit.id).map((b) => b.id));
      return {
        ...data,
        documents: data.documents.filter((d) => d.id !== edit.id),
        markups: data.markups.filter((m) => m.docId !== edit.id),
        bookmarks: data.bookmarks.filter((b) => b.docId !== edit.id),
        quickLinks: data.quickLinks.filter((q) => q.docId !== edit.id && !removedBookmarkIds.has(q.targetBookmarkId)),
        pins: data.pins.filter((p) => p.docId !== edit.id),
      };
    }

    case 'addMarkup': {
      const markup: PidMarkup = {
        ...edit.markup,
        page: Math.max(1, Math.floor(edit.markup.page)),
        points: normalizePoints(edit.markup.points),
        layer: edit.markup.layer ?? defaultLayerForKind(edit.markup.kind),
        visible: edit.markup.visible ?? true,
      };
      return { ...data, markups: [...data.markups, markup] };
    }

    case 'updateMarkup':
      return {
        ...data,
        markups: data.markups.map((m) => {
          if (m.id !== edit.id) return m;
          const nextPoints = edit.patch.points ? normalizePoints(edit.patch.points) : m.points;
          return { ...m, ...edit.patch, points: nextPoints };
        }),
      };

    case 'removeMarkup':
      return { ...data, markups: data.markups.filter((m) => m.id !== edit.id) };

    case 'clearPageMarkups':
      return {
        ...data,
        markups: data.markups.filter(
          (m) => !(m.docId === edit.docId && m.page === edit.page && (!edit.layer || m.layer === edit.layer)),
        ),
      };

    case 'addBookmark': {
      const bookmark: PidBookmark = {
        ...edit.bookmark,
        page: Math.max(1, Math.floor(edit.bookmark.page)),
        x: clamp01(edit.bookmark.x),
        y: clamp01(edit.bookmark.y),
        zoom: clampZoom(edit.bookmark.zoom),
      };
      return { ...data, bookmarks: [...data.bookmarks, bookmark] };
    }

    case 'updateBookmark':
      return {
        ...data,
        bookmarks: data.bookmarks.map((b) => {
          if (b.id !== edit.id) return b;
          return {
            ...b,
            ...edit.patch,
            x: edit.patch.x !== undefined ? clamp01(edit.patch.x) : b.x,
            y: edit.patch.y !== undefined ? clamp01(edit.patch.y) : b.y,
            zoom: edit.patch.zoom !== undefined ? clampZoom(edit.patch.zoom) : b.zoom,
          };
        }),
      };

    case 'removeBookmark':
      return {
        ...data,
        bookmarks: data.bookmarks.filter((b) => b.id !== edit.id),
        quickLinks: data.quickLinks.filter((q) => q.targetBookmarkId !== edit.id),
      };

    case 'addQuickLink': {
      const quickLink: PidQuickLink = {
        ...edit.quickLink,
        page: Math.max(1, Math.floor(edit.quickLink.page)),
        x: clamp01(edit.quickLink.x),
        y: clamp01(edit.quickLink.y),
      };
      return { ...data, quickLinks: [...data.quickLinks, quickLink] };
    }

    case 'updateQuickLink':
      return {
        ...data,
        quickLinks: data.quickLinks.map((q) => {
          if (q.id !== edit.id) return q;
          return {
            ...q,
            ...edit.patch,
            x: edit.patch.x !== undefined ? clamp01(edit.patch.x) : q.x,
            y: edit.patch.y !== undefined ? clamp01(edit.patch.y) : q.y,
          };
        }),
      };

    case 'removeQuickLink':
      return { ...data, quickLinks: data.quickLinks.filter((q) => q.id !== edit.id) };

    case 'addPin': {
      const pin: PidPhaPin = {
        ...edit.pin,
        page: Math.max(1, Math.floor(edit.pin.page)),
        x: clamp01(edit.pin.x),
        y: clamp01(edit.pin.y),
      };
      return { ...data, pins: [...data.pins, pin] };
    }

    case 'updatePin':
      return {
        ...data,
        pins: data.pins.map((p) => {
          if (p.id !== edit.id) return p;
          return {
            ...p,
            ...edit.patch,
            x: edit.patch.x !== undefined ? clamp01(edit.patch.x) : p.x,
            y: edit.patch.y !== undefined ? clamp01(edit.patch.y) : p.y,
          };
        }),
      };

    case 'removePin':
      return { ...data, pins: data.pins.filter((p) => p.id !== edit.id) };

    case 'setDefaultPinMode':
      return { ...data, defaultPinMode: edit.mode };

    case 'setLayerVisible':
      return {
        ...data,
        layers: { ...data.layers, [edit.layer]: edit.visible },
      };

    case 'toggleLayer':
      return {
        ...data,
        layers: { ...data.layers, [edit.layer]: !data.layers[edit.layer] },
      };

    case 'replaceAll':
      return edit.data;
  }
}

// ---- Navigation history helpers (back / forward jumps across P&IDs) ----

export const MAX_NAV_HISTORY = 50;

export function emptyNavHistory(initial?: PidViewport): PidNavHistory {
  return initial ? { entries: [initial], index: 0 } : { entries: [], index: -1 };
}

function sameViewport(a: PidViewport, b: PidViewport): boolean {
  return (
    a.docId === b.docId &&
    a.page === b.page &&
    Math.abs(a.x - b.x) < 0.005 &&
    Math.abs(a.y - b.y) < 0.005 &&
    Math.abs(a.zoom - b.zoom) < 0.01
  );
}

/** Push a jump target onto history, trimming any forward entries after the current index. */
export function pushJump(history: PidNavHistory, next: PidViewport): PidNavHistory {
  const normalized: PidViewport = {
    docId: next.docId,
    page: Math.max(1, Math.floor(next.page)),
    x: clamp01(next.x),
    y: clamp01(next.y),
    zoom: clampZoom(next.zoom),
  };
  const current = currentViewport(history);
  if (current && sameViewport(current, normalized)) return history;
  const trimmed = history.entries.slice(0, history.index + 1);
  trimmed.push(normalized);
  const capped = trimmed.length > MAX_NAV_HISTORY ? trimmed.slice(trimmed.length - MAX_NAV_HISTORY) : trimmed;
  return { entries: capped, index: capped.length - 1 };
}

export function canGoBack(history: PidNavHistory): boolean {
  return history.index > 0;
}

export function canGoForward(history: PidNavHistory): boolean {
  return history.index >= 0 && history.index < history.entries.length - 1;
}

export function currentViewport(history: PidNavHistory): PidViewport | null {
  if (history.index < 0 || history.index >= history.entries.length) return null;
  return history.entries[history.index];
}

export function goBack(history: PidNavHistory): { history: PidNavHistory; target: PidViewport | null } {
  if (!canGoBack(history)) return { history, target: null };
  const nextIndex = history.index - 1;
  return {
    history: { ...history, index: nextIndex },
    target: history.entries[nextIndex],
  };
}

export function goForward(history: PidNavHistory): { history: PidNavHistory; target: PidViewport | null } {
  if (!canGoForward(history)) return { history, target: null };
  const nextIndex = history.index + 1;
  return {
    history: { ...history, index: nextIndex },
    target: history.entries[nextIndex],
  };
}

// ---- Lookup & query helpers ----

export function markupsOnPage(
  data: PidStudioData,
  docId: string,
  page: number,
  options?: { includeHidden?: boolean },
): PidMarkup[] {
  const includeHidden = options?.includeHidden ?? false;
  return data.markups.filter((m) => {
    if (m.docId !== docId || m.page !== page) return false;
    if (includeHidden) return true;
    return m.visible !== false && data.layers[m.layer] !== false;
  });
}

export function findBookmark(data: PidStudioData, bookmarkId: string): PidBookmark | undefined {
  return data.bookmarks.find((b) => b.id === bookmarkId);
}

export function bookmarkToViewport(bookmark: PidBookmark): PidViewport {
  return {
    docId: bookmark.docId,
    page: bookmark.page,
    x: bookmark.x,
    y: bookmark.y,
    zoom: bookmark.zoom,
  };
}

export function quickLinksOnPage(data: PidStudioData, docId: string, page: number): PidQuickLink[] {
  return data.quickLinks.filter((q) => q.docId === docId && q.page === page);
}

export function resolveQuickLink(data: PidStudioData, quickLinkId: string): PidViewport | null {
  const link = data.quickLinks.find((q) => q.id === quickLinkId);
  if (!link) return null;
  const target = findBookmark(data, link.targetBookmarkId);
  return target ? bookmarkToViewport(target) : null;
}

export function pinsOnPage(data: PidStudioData, docId: string, page: number): PidPhaPin[] {
  return data.pins.filter((p) => p.docId === docId && p.page === page);
}

export function pinsForNode(data: PidStudioData, nodeId: string): PidPhaPin[] {
  return data.pins.filter((p) => p.nodeId === nodeId);
}

export function pinsForScenario(data: PidStudioData, scenarioId: string): PidPhaPin[] {
  return data.pins.filter((p) => p.scenarioId === scenarioId);
}

export function pinToViewport(pin: PidPhaPin, zoom = 1.5): PidViewport {
  return {
    docId: pin.docId,
    page: pin.page,
    x: pin.x,
    y: pin.y,
    zoom: clampZoom(zoom),
  };
}

export function nextPinLabel(pins: PidPhaPin[], pinMode: PinMode): string {
  const prefix = pinMode === 'cause' ? 'C' : 'Q';
  const count = pins.filter((p) => p.pinMode === pinMode).length + 1;
  return `${prefix}-${count}`;
}

export function newPidDocument(name: string, pageCount: number, extras?: Partial<PidDocument>): PidDocument {
  return {
    id: newId(),
    name,
    pageCount: Math.max(1, Math.floor(pageCount)),
    ...extras,
  };
}

/** Build an SVG path of scalloped revision-cloud arcs around a 2-point bounding box. */
export function buildRevisionCloudPath(points: NormalizedPoint[], width: number, height: number): string {
  if (points.length < 2) return '';
  const p0 = denormalizePoint(points[0], width, height);
  const p1 = denormalizePoint(points[points.length - 1], width, height);
  const minX = Math.min(p0.x, p1.x);
  const maxX = Math.max(p0.x, p1.x);
  const minY = Math.min(p0.y, p1.y);
  const maxY = Math.max(p0.y, p1.y);
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 4 || h < 4) return '';

  const arcSize = Math.max(12, Math.min(26, Math.min(w, h) / 3));
  const cols = Math.max(2, Math.round(w / arcSize));
  const rows = Math.max(2, Math.round(h / arcSize));
  const dx = w / cols;
  const dy = h / rows;
  const rx = dx * 0.55;
  const ry = dy * 0.55;

  const parts: string[] = [`M ${minX.toFixed(1)} ${minY.toFixed(1)}`];
  // Top edge left -> right
  for (let i = 1; i <= cols; i++) {
    parts.push(`A ${rx.toFixed(1)} ${rx.toFixed(1)} 0 0 1 ${(minX + i * dx).toFixed(1)} ${minY.toFixed(1)}`);
  }
  // Right edge top -> bottom
  for (let i = 1; i <= rows; i++) {
    parts.push(`A ${ry.toFixed(1)} ${ry.toFixed(1)} 0 0 1 ${maxX.toFixed(1)} ${(minY + i * dy).toFixed(1)}`);
  }
  // Bottom edge right -> left
  for (let i = 1; i <= cols; i++) {
    parts.push(`A ${rx.toFixed(1)} ${rx.toFixed(1)} 0 0 1 ${(maxX - i * dx).toFixed(1)} ${maxY.toFixed(1)}`);
  }
  // Left edge bottom -> top
  for (let i = 1; i <= rows; i++) {
    parts.push(`A ${ry.toFixed(1)} ${ry.toFixed(1)} 0 0 1 ${minX.toFixed(1)} ${(maxY - i * dy).toFixed(1)}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

/** Encode a Uint8Array to base64 safely in chunks without call-stack overflow. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Decode a base64 string into a Uint8Array. */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

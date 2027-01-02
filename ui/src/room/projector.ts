// The Room view's logic, with no React and no Tauri, so it can be tested:
// what the projector is told about the current cause, live in-place editing,
// multi-screen payloads (HAZOP, LOPA, Checklists, Setup), P&ID & Risk Matrix
// context, freeze state, theme, layout, and text-size preferences.
import { appearanceOf, FONT_STACKS } from '../shared/appearance';
import { checklistsOf, migrateFromGovernance } from '../checklists/checklists';
import { governanceOf } from '../study/governance';
import { layout, ownText, setupOf, stageOf } from '../study/hazop';
import { NOTHING, linesFor, type History } from './lookback';
import {
  KEY as LOPA_KEY,
  asFrequency,
  frequencyWords,
  notCounted,
  setupOf as lopaSetupOf,
  shortAnswer,
  shown,
  summarize,
} from '../study/lopa';
import {
  consequenceLetter,
  linkedItems,
  type Entries,
  type Entry,
  type Index,
  type RoomChecklistScreen,
  type RoomData,
  type RoomField,
  type RoomLiveEdit,
  type RoomLopaScreen,
  type RoomMatrixContext,
  type RoomMatrixStagePin,
  type RoomPidContext,
  type RoomSiblingConsequence,
  type RoomViewMode,
} from '../study/model';
import { drawingRegister } from '../pid/drawing-links';
import { pidStudioOf } from '../pid/pid-studio';
import { matrixOf, ratingOf, ratingText, textOn, type Matrix } from '../study/risk';
import { measureOf, progressOf, progressSentence, type Measure } from '../study/progress';
import { causeGroups } from '../study/study-walk';

function roomProgress(index: Index, deviations: Entry[], measure: Measure): RoomData['progress'] {
  if (measure.by === 'hidden') return null;
  const count = progressOf(index, deviations, measure);
  return { ...count, words: progressSentence(count, measure) };
}

/** An unrated chip is grey. */
const NO_RANK = '#e0e0e0';

export type { RoomData } from '../study/model';

export type DiscussingExtra = {
  activeView?: RoomViewMode;
  activeViewLabel?: string;
  activeSheetId?: string;
  selectedFieldId?: string | null;
};

/** Checks whether a selected or live field id matches a RoomField (handles both `risk:before` and `before`). */
export function matchesRoomField(
  field: Pick<RoomField, 'id' | 'type'>,
  fieldId: string | null | undefined,
): boolean {
  if (!fieldId) return false;
  if (field.id === fieldId) return true;
  if (field.type === 'risk' && field.id === `risk:${fieldId}`) return true;
  return false;
}

/** Normalizes a workbook column/stage id against the room's visible fields (e.g. `before` -> `risk:before`). */
export function normalizeSelectedFieldId(
  fields: readonly Pick<RoomField, 'id' | 'type'>[],
  fieldId: string | null | undefined,
): string | null {
  if (!fieldId) return null;
  const matched = fields.find((f) => matchesRoomField(f, fieldId));
  return matched ? matched.id : fieldId;
}

/** Resolves the active highlighted field id for Room View (live typing takes precedence over single-click selection). */
export function activeRoomFieldId(data: Pick<RoomData, 'liveEdit' | 'selectedFieldId'> | null | undefined): string | null {
  if (!data) return null;
  return data.liveEdit?.fieldId ?? data.selectedFieldId ?? null;
}

function buildMatrixContext(matrix: Matrix, current: Entry | undefined): RoomMatrixContext {
  const pins: RoomMatrixStagePin[] = [];
  if (current) {
    for (const stage of matrix.stages) {
      const r = ratingOf(matrix, current, stage.id);
      if (r.likelihood && r.worst) {
        pins.push({
          stageId: stage.id,
          stageName: stage.name,
          sevId: r.worst.severity.id,
          likId: r.likelihood.id,
          label: ratingText(r),
          color: r.worst.risk.color,
          ink: textOn(r.worst.risk.color),
        });
      }
    }
  }
  return {
    severities: matrix.severities.map((s) => ({ id: s.id, code: s.code, name: s.name })),
    likelihoods: matrix.likelihoods.map((l) => ({ id: l.id, code: l.code, name: l.name })),
    risks: matrix.risks.map((r) => ({ id: r.id, name: r.name, color: r.color, action: r.action })),
    cells: matrix.cells,
    severityOnRows: matrix.severityOnRows,
    pins,
  };
}

function buildPidContext(entries: Entries, index: Index, node: Entry, scenarioId: string): RoomPidContext {
  const pid = pidStudioOf(entries);
  const nodeIdx = Math.max(0, index.nodes.findIndex((n) => n.id === node.id));
  const regs = drawingRegister(entries, pid);
  return {
    activeNodeId: node.id,
    activeNodeName: node.text || `Node ${nodeIdx + 1}`,
    activeNodeIndex: nodeIdx + 1,
    activeScenarioId: scenarioId,
    documents: pid.documents.map((d) => ({
      id: d.id,
      name: d.name,
      assetId: d.assetId,
      pageCount: d.pageCount,
      dataBase64: d.dataBase64,
    })),
    markups: pid.markups.map((m) => ({
      id: m.id,
      docId: m.docId,
      page: m.page,
      kind: m.kind,
      nodeId: m.nodeId,
      color: m.color,
      linetype: m.linetype,
      points: m.points,
      text: m.text,
      strokeWidth: m.strokeWidth,
      layer: m.layer,
      visible: m.visible,
    })),
    pins: pid.pins.map((p) => ({
      id: p.id,
      docId: p.docId,
      page: p.page,
      x: p.x,
      y: p.y,
      pinMode: p.pinMode,
      nodeId: p.nodeId,
      deviationId: p.deviationId,
      scenarioId: p.scenarioId,
      label: p.label,
    })),
    layers: { ...pid.layers },
    drawings: regs.map((d) => ({ number: d.number, title: d.title, rev: d.revision })),
  };
}

function buildLopaScreen(entries: Entries, index: Index, sheetId?: string): RoomLopaScreen | null {
  const sheets = summarize(entries, index);
  if (!sheets.length) return null;
  const picked = (sheetId ? sheets.find((s) => s.sheet.id === sheetId) : undefined) ?? sheets[0]!;
  const setup = lopaSetupOf(entries);
  const freq = asFrequency(picked.input.frequency);
  const openWarnings = picked.independenceWarnings.filter((w) => !w.resolved).map((w) => w.message);
  return {
    id: picked.sheet.id,
    title: picked.sheet.text || 'Untitled LOPA sheet',
    initiatingEvent: picked.sheet.values[LOPA_KEY.event] ?? '',
    initiatingFrequency: freq === null ? 'Not set' : frequencyWords(freq, setup.numbers),
    targetFrequency: picked.input.target === null ? 'Not set' : frequencyWords(picked.input.target, setup.numbers),
    mitigatedFrequency:
      picked.verdict.state === 'incomplete' ? 'Incomplete' : frequencyWords(picked.verdict.mitigated, setup.numbers),
    verdictState: picked.verdict.state,
    verdictText: shortAnswer(picked.verdict),
    ...(picked.verdict.state === 'check' ? { verdictNote: picked.verdict.reason } : {}),
    ...(openWarnings.length ? { independenceWarnings: openWarnings } : {}),
    layers: picked.input.layers.map((l) => ({
      name: l.name || 'Unnamed layer',
      pfd: `${setup.numbers === 'factor' ? 'RRF' : 'PFD'} ${shown(l.pfd, setup.numbers)}`,
      counted: !notCounted(l, setup),
    })),
    modifiers: picked.input.modifiers.map((m) => ({
      name: m.name || 'Modifier',
      pfd: shown(m.chance, setup.numbers),
    })),
  };
}

function buildChecklistScreen(entries: Entries): RoomChecklistScreen | null {
  const raw = checklistsOf(entries);
  const data = raw.checklists.length ? raw : migrateFromGovernance(governanceOf(entries).checklists);
  const first = data.checklists[0];
  if (!first) return null;
  const done = first.questions.filter((q) => q.status !== 'unanswered').length;
  return {
    title: first.title || 'Checklist',
    done,
    total: first.questions.length,
    items: first.questions.slice(0, 40).map((q) => ({
      section: q.section,
      prompt: q.prompt,
      status: q.status,
      notes: q.notes,
    })),
  };
}

/**
 * The cause and consequence being discussed, column by column, laid out the way the team set up
 * its worksheet: their names, their order, their own columns, nothing hidden.
 * `scenario` is the scenario (or cause) the scribe is in; without one, the last scenario is shown.
 */
export function discussing(
  entries: Entries,
  index: Index,
  title: string,
  node: Entry,
  deviation: Entry,
  scenario: string | null,
  extra?: DiscussingExtra,
): RoomData {
  const setup = setupOf(entries);
  const matrix = matrixOf(entries);
  const groups = causeGroups(index, deviation.id);
  const flat: { groupIndex: number; subIndex: number; subCount: number; cause: Entry; scenario: Entry; siblings: Entry[] }[] = [];
  groups.forEach((g, gi) => {
    const n = g.scenarios.length;
    g.scenarios.forEach((sc, si) =>
      flat.push({ groupIndex: gi, subIndex: si, subCount: n, cause: g.cause, scenario: sc, siblings: g.scenarios }),
    );
  });
  const picked =
    flat.find((x) => x.scenario.id === scenario) ??
    flat.find((x) => x.cause.id === scenario) ??
    flat[flat.length - 1];
  const current = picked?.scenario;
  const deviations = index.childrenOf(node.id).filter((d) => d.kind === 'deviation');

  const fields = layout(setup, matrix.stages)
    .filter((column) => !column.hidden)
    .map((column): RoomField => {
      const lines = current ? linesFor(entries, index, matrix, column, current).filter(Boolean) : [];
      const itemIds =
        current && (column.id === 'safeguards' || column.id === 'recommendations')
          ? linkedItems(entries, index, current.id, column.id === 'safeguards' ? 'safeguard' : 'recommendation')
              .filter((x) => Boolean(x.item.text))
              .map((x) => x.item.id)
          : undefined;
      const name =
        column.id === 'consequence' && picked && picked.subCount > 1
          ? `${column.name} (${picked.subIndex + 1} of ${picked.subCount})`
          : column.name;
      const field: RoomField = { id: column.id, name, type: column.type, lines, ...(itemIds ? { itemIds } : {}) };
      if (column.type !== 'risk') return field;
      const rank = current && ratingOf(matrix, current, stageOf(column)).worst?.risk;
      const color = rank?.color ?? NO_RANK;
      return { ...field, color, ink: textOn(color) };
    });

  const firstStageId = matrix.stages[0]?.id;
  const allConsequences: RoomSiblingConsequence[] =
    picked && picked.subCount > 1
      ? picked.siblings.map((sc, idx) => {
          const r = firstStageId ? ratingOf(matrix, sc, firstStageId) : undefined;
          const color = r?.worst?.risk.color;
          return {
            id: sc.id,
            letter: consequenceLetter(idx, picked.subCount),
            detail: sc.detail,
            rating: r ? ratingText(r) : '',
            ...(color ? { color, ink: textOn(color) } : {}),
          };
        })
      : [];

  const activeView = extra?.activeView ?? 'hazop';

  return {
    title,
    node: node.text,
    nodeId: node.id,
    intent: node.detail,
    nodeFields: setup.nodeFields.filter((f) => !f.hidden).map((f) => ({ name: f.name, value: ownText(f, node) })),
    deviation: deviation.text,
    fields,
    causeNumber: picked ? picked.groupIndex + 1 : 0,
    causeCount: groups.length,
    causeEntryId: picked?.cause.id ?? '',
    deviationId: deviation.id,
    causeId: current?.id ?? '',
    progress: roomProgress(index, deviations, measureOf(setup)),
    typing: '',
    liveEdit: null,
    selectedFieldId: normalizeSelectedFieldId(fields, extra?.selectedFieldId),
    activeView,
    activeViewLabel: extra?.activeViewLabel,
    allConsequences,
    matrixContext: buildMatrixContext(matrix, current),
    pidContext: buildPidContext(entries, index, node, current?.id ?? ''),
    lopaScreen: activeView === 'lopa' ? buildLopaScreen(entries, index, extra?.activeSheetId) : null,
    checklistScreen: activeView === 'checklists' ? buildChecklistScreen(entries) : null,
    appearance: (() => {
      const a = appearanceOf(entries);
      return { fontStack: FONT_STACKS[a.fontFamily].stack, accentColor: a.accentColor, badgeStyle: a.badgeStyle };
    })(),
  };
}

/** Maps a worksheet cell identifier and draft text into a structured `RoomLiveEdit` for in-place updates (A11). */
export function parseLiveEdit(cell: string | null | undefined, text: string, entries?: Entries): RoomLiveEdit | null {
  if (!cell) return null;
  if (cell.startsWith('add:cause:')) return { cell, fieldId: 'add-cause', ownerId: cell.slice('add:cause:'.length), isAdd: true, text };
  if (cell.startsWith('add:safeguard:')) return { cell, fieldId: 'safeguards', ownerId: cell.slice('add:safeguard:'.length), isAdd: true, text };
  if (cell.startsWith('add:recommendation:')) return { cell, fieldId: 'recommendations', ownerId: cell.slice('add:recommendation:'.length), isAdd: true, text };
  if (cell.endsWith(':text')) {
    const id = cell.slice(0, -':text'.length);
    const kind = entries?.get(id)?.kind;
    if (entries && !kind) return null;
    if (kind === 'node' || kind === 'deviation') return { cell, fieldId: kind, ownerId: id, text };
    return { cell, fieldId: 'cause', ownerId: id, text };
  }
  if (cell.endsWith(':detail')) {
    const id = cell.slice(0, -':detail'.length);
    const kind = entries?.get(id)?.kind;
    if (entries && !kind) return null;
    if (kind === 'node') return { cell, fieldId: 'intent', ownerId: id, text };
    return { cell, fieldId: 'consequence', ownerId: id, text };
  }
  const colIdx = cell.indexOf(':col:');
  if (colIdx >= 0) {
    const id = cell.slice(0, colIdx);
    if (entries && !entries.has(id)) return null;
    return { cell, fieldId: cell.slice(colIdx + ':col:'.length), ownerId: id, text };
  }
  const colon = cell.indexOf(':');
  if (colon > 0) {
    const linkId = cell.slice(0, colon);
    const itemId = cell.slice(colon + 1);
    const link = entries?.get(linkId);
    const kind = entries?.get(itemId)?.kind;
    const ownerId = link?.parent ?? undefined;
    if (kind === 'safeguard') return { cell, fieldId: 'safeguards', ownerId, itemId, text };
    if (kind === 'recommendation') return { cell, fieldId: 'recommendations', ownerId, itemId, text };
  }
  return null;
}

/** Applies live in-place typing into the matching section card of `RoomData` without mutating the input (A11). */
export function applyLiveEdit(data: RoomData): RoomData {
  const edit = data.liveEdit;
  if (!edit) return data;
  if (edit.fieldId === 'intent') {
    if (edit.ownerId && data.nodeId && edit.ownerId !== data.nodeId) return data;
    return { ...data, intent: edit.text };
  }
  if (edit.fieldId === 'node') {
    if (edit.ownerId && data.nodeId && edit.ownerId !== data.nodeId) return data;
    return { ...data, node: edit.text };
  }
  if (edit.fieldId === 'deviation') {
    if (edit.ownerId && data.deviationId && edit.ownerId !== data.deviationId) return data;
    return { ...data, deviation: edit.text };
  }
  if (
    edit.ownerId &&
    edit.fieldId !== 'add-cause' &&
    edit.ownerId !== data.causeId &&
    edit.ownerId !== data.causeEntryId
  ) {
    return data;
  }

  let matched = false;
  const fields = data.fields.map((f): RoomField => {
    if (f.id !== edit.fieldId) return f;
    matched = true;
    if (f.id === 'safeguards' || f.id === 'recommendations') {
      const nextLines = [...f.lines];
      if (edit.isAdd) {
        if (!edit.text.trim()) return { ...f, liveIndex: nextLines.length };
        nextLines.push(edit.text);
        return { ...f, lines: nextLines, liveIndex: nextLines.length - 1 };
      }
      const idx = edit.itemId && f.itemIds ? f.itemIds.indexOf(edit.itemId) : -1;
      if (idx >= 0) {
        nextLines[idx] = edit.text;
        return { ...f, lines: nextLines, liveIndex: idx };
      }
      if (nextLines.length > 0) {
        nextLines[nextLines.length - 1] = edit.text;
        return { ...f, lines: nextLines, liveIndex: nextLines.length - 1 };
      }
      return { ...f, lines: edit.text ? [edit.text] : [], liveIndex: 0 };
    }
    return { ...f, lines: edit.text ? [edit.text] : [], liveIndex: 0 };
  });

  return matched ? { ...data, fields } : data;
}

/** Estimates total word count in the currently displayed scenario to detect word-heavy studies (A15b). */
export function estimateScenarioWords(data: RoomData): number {
  let words = 0;
  for (const f of data.fields) {
    if (f.type === 'risk') continue;
    for (const line of f.lines) {
      const trimmed = line.trim();
      if (trimmed) words += trimmed.split(/\s+/).length;
    }
  }
  return words;
}

// ---- Freeze ----

/** Everything the projector draws from. */
export type Picture = { data: RoomData | null; history: History };

/** `live` follows the scribe. While `held` has a picture, that is what stays up. */
export type Screen = { live: Picture; held: Picture | null };

export type ScreenEvent = { show: RoomData } | { history: History } | 'freeze';

export const BLANK: Screen = { live: { data: null, history: NOTHING }, held: null };

export function nextScreen(screen: Screen, event: ScreenEvent): Screen {
  if (event === 'freeze') {
    if (screen.held) return { ...screen, held: null };
    // Before the worksheet has sent anything there is nothing to hold.
    return screen.live.data ? { ...screen, held: screen.live } : screen;
  }
  const live = 'show' in event ? { ...screen.live, data: event.show } : { ...screen.live, history: event.history };
  return { ...screen, live };
}

// ---- Room display preferences (stored per display / PC, not in the study file) ----

export type Theme = 'light' | 'dark';
export type RoomLayout = 'sheet' | 'spotlight' | 'split-pid' | 'pid' | 'split-matrix' | 'matrix';

export const THEME_KEY = 'hazwright.roomTheme';
export const ROOM_FONT_SCALE_KEY = 'hazwright.roomFontScale';
export const ROOM_SECTION_SCALES_KEY = 'hazwright.roomSectionScales';
export const ROOM_LAYOUT_KEY = 'hazwright.roomLayout';

const VALID_LAYOUTS = new Set<RoomLayout>(['sheet', 'spotlight', 'split-pid', 'pid', 'split-matrix', 'matrix']);

/** Anything but a stored "dark" means light, which reads best on a projector in a lit room. */
export const readTheme = (stored: string | null): Theme => (stored === 'dark' ? 'dark' : 'light');

export function clampRoomScale(value: number, min = 0.65, max = 1.8): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(Math.min(max, Math.max(min, value)) * 100) / 100;
}

export function readRoomFontScale(stored: string | null): number {
  if (!stored) return 1;
  return clampRoomScale(Number(stored));
}

export function readRoomSectionScales(stored: string | null): Record<string, number> {
  if (!stored) return {};
  try {
    const parsed = JSON.parse(stored) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = clampRoomScale(v, 0.7, 1.8);
    }
    return out;
  } catch {
    return {};
  }
}

export function readRoomLayout(stored: string | null): RoomLayout {
  return stored && VALID_LAYOUTS.has(stored as RoomLayout) ? (stored as RoomLayout) : 'sheet';
}

export type RoomPrimaryKind = 'hazop' | 'lopa' | 'checklists';

export type RoomRenderPlan = {
  /** Primary pane content for sheet / spotlight / split-left. Never a Risk Matrix so `setup` cannot hijack Sheet or duplicate Split + Matrix. */
  primary: RoomPrimaryKind;
  /** Full-screen side panel when layout is `pid` or `matrix`. */
  fullPanel: 'pid' | 'matrix' | null;
  /** Secondary right-hand panel when layout is `split-pid` or `split-matrix`. */
  splitPanel: 'pid' | 'matrix' | null;
  /** Whether the lower "Recorded so far" drawer is shown (strictly sheet + HAZOP). */
  showHistory: boolean;
  /** Whether the header Hide/Show history toggle applies to the active render plan. */
  canToggleHistory: boolean;
};

/**
 * Resolves what Room View renders for a given layout, active main-window screen, and history drawer state.
 * Keeps `Sheet`, `Spotlight`, `Split + Matrix`, and `Matrix` strictly deterministic and prevents
 * `activeView === 'setup'` from hijacking `Sheet` with a stuck Risk Matrix or duplicating `Split + Matrix`.
 */
export function resolveRoomView(
  layout: RoomLayout,
  data: Pick<RoomData, 'activeView' | 'lopaScreen' | 'checklistScreen'>,
  drawer: boolean,
): RoomRenderPlan {
  const primary: RoomPrimaryKind =
    data.activeView === 'lopa' && data.lopaScreen
      ? 'lopa'
      : data.activeView === 'checklists' && data.checklistScreen
        ? 'checklists'
        : 'hazop';
  const fullPanel = layout === 'pid' ? 'pid' : layout === 'matrix' ? 'matrix' : null;
  const splitPanel = layout === 'split-pid' ? 'pid' : layout === 'split-matrix' ? 'matrix' : null;
  const canToggleHistory = layout === 'sheet' && primary === 'hazop';
  const showHistory = drawer && canToggleHistory;
  return { primary, fullPanel, splitPanel, showHistory, canToggleHistory };
}

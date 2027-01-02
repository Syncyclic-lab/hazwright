import { describe, expect, it } from 'vitest';
import { buildIndex, type Entry } from '../study/model';
import {
  applyPidEdit,
  base64ToBytes,
  bookmarkToViewport,
  buildRevisionCloudPath,
  bytesToBase64,
  canGoBack,
  canGoForward,
  clamp01,
  currentViewport,
  defaultLayerForKind,
  denormalizePoint,
  emptyNavHistory,
  emptyPidStudio,
  findBookmark,
  goBack,
  goForward,
  isNetworkPath,
  linetypeDash,
  livePin,
  markupsOnPage,
  MAX_INLINE_PDF_BYTES,
  MAX_NAV_HISTORY,
  nextPinLabel,
  NODE_COLORS,
  NODE_MAX,
  nodeStyle,
  normalizePoint,
  parsePidStudioJson,
  PID_ID,
  pidStudioOf,
  pinDescription,
  pinsForNode,
  pinsForScenario,
  pinsOnPage,
  pinChoices,
  pinTargetLabel,
  pinTargetMap,
  pinTargets,
  pinToViewport,
  pushJump,
  quickLinksOnPage,
  REDLINE_COLOR,
  resolveQuickLink,
  sanitizePidStudioForSave,
  shouldInlinePdf,
  type PidBookmark,
  type PidDocument,
  type PidMarkup,
  type PidPhaPin,
  type PidQuickLink,
  isStrayStroke,
} from './pid-studio';
import { subrowStudy } from '../study/walk-fixture';

const doc1: PidDocument = { id: 'doc-1', name: 'PID-101.pdf', pageCount: 3, filePath: '/drawings/PID-101.pdf' };
const doc2: PidDocument = { id: 'doc-2', name: 'PID-102.pdf', pageCount: 2 };

const makeEntry = (detail: string): Entry => ({
  id: PID_ID,
  kind: 'setup',
  parent: null,
  item: null,
  position: 0,
  text: '',
  detail,
  values: {},
});

describe('pid-studio persistence & size safety', () => {
  it('reads defaults when setup:pid is absent or malformed', () => {
    expect(pidStudioOf(new Map())).toEqual(emptyPidStudio());
    expect(parsePidStudioJson('not json')).toEqual(emptyPidStudio());
    expect(parsePidStudioJson('')).toEqual(emptyPidStudio());
  });

  it('parses and caches setup:pid JSON from study entries', () => {
    const saved = applyPidEdit(emptyPidStudio(), { change: 'setDefaultPinMode', mode: 'consequence' });
    const entry = makeEntry(JSON.stringify(saved));
    const entries = new Map([[PID_ID, entry]]);
    const first = pidStudioOf(entries);
    const second = pidStudioOf(entries);
    expect(first).toBe(second); // WeakMap cache hit
    expect(first.defaultPinMode).toBe('consequence');
    expect(first.layers).toEqual({ nodes: true, flow: true, tags: true, notes: true });
  });

  it('avoids inlining PDFs that have an assetId (C4), local filePath, or exceed MAX_INLINE_PDF_BYTES', () => {
    expect(shouldInlinePdf(1024, undefined)).toBe(true);
    expect(shouldInlinePdf(1024, '/path/to/pid.pdf')).toBe(false);
    expect(shouldInlinePdf(1024, undefined, MAX_INLINE_PDF_BYTES, 'asset-1')).toBe(false);
    expect(shouldInlinePdf(MAX_INLINE_PDF_BYTES + 1, undefined)).toBe(false);

    let data = applyPidEdit(emptyPidStudio(), {
      change: 'addDocument',
      document: { id: 'a', name: 'linked.pdf', pageCount: 1, filePath: '/tmp/a.pdf', dataBase64: 'AAAA', sizeBytes: 100 },
    });
    data = applyPidEdit(data, {
      change: 'addDocument',
      document: { id: 'b', name: 'small.pdf', pageCount: 1, dataBase64: 'BBBB', sizeBytes: 100 },
    });
    data = applyPidEdit(data, {
      change: 'addDocument',
      document: { id: 'c', name: 'embedded.pdf', pageCount: 1, assetId: 'asset-c', dataBase64: 'CCCC', sizeBytes: 100 },
    });
    const sanitized = sanitizePidStudioForSave(data);
    expect(sanitized.documents.find((d) => d.id === 'a')?.dataBase64).toBeUndefined();
    expect(sanitized.documents.find((d) => d.id === 'b')?.dataBase64).toBe('BBBB');
    expect(sanitized.documents.find((d) => d.id === 'c')?.dataBase64).toBeUndefined();
    expect(sanitized.documents.find((d) => d.id === 'c')?.assetId).toBe('asset-c');
  });

  it('detects UNC and network paths to prevent auto-reading remote shares (R1, N5)', () => {
    expect(isNetworkPath('\\\\attacker\\share\\pid.pdf')).toBe(true);
    expect(isNetworkPath('//attacker/share/pid.pdf')).toBe(true);
    expect(isNetworkPath('\\/server\\share\\pid.pdf')).toBe(true);
    expect(isNetworkPath('/\\server\\share\\pid.pdf')).toBe(true);
    expect(isNetworkPath('\\\\?\\UNC\\server\\share\\pid.pdf')).toBe(true);
    expect(isNetworkPath('\\??\\UNC\\server\\share\\pid.pdf')).toBe(true);
    expect(isNetworkPath('smb://server/share/pid.pdf')).toBe(true);
    expect(isNetworkPath('http://evil.example.com/pid.pdf')).toBe(true);
    expect(isNetworkPath('https://evil.example.com/pid.pdf')).toBe(true);
    expect(isNetworkPath('ftp://evil.example.com/pid.pdf')).toBe(true);
    expect(isNetworkPath('file://server/share/pid.pdf')).toBe(true);

    expect(isNetworkPath('C:\\Users\\engineer\\pid.pdf')).toBe(false);
    expect(isNetworkPath('/home/engineer/drawings/pid.pdf')).toBe(false);
    expect(isNetworkPath('')).toBe(false);
    expect(isNetworkPath(undefined)).toBe(false);
  });

  it('round-trips Uint8Array bytes through base64', () => {
    const src = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const decoded = base64ToBytes(bytesToBase64(src));
    expect(Array.from(decoded)).toEqual(Array.from(src));
  });
});

describe('pid-editor aligned node styles & coordinates', () => {
  it('provides 60 unique node styles without using redline red', () => {
    expect(NODE_COLORS).not.toContain(REDLINE_COLOR);
    const seen = new Set<string>();
    for (let n = 1; n <= NODE_MAX; n++) {
      const st = nodeStyle(n);
      seen.add(`${st.color}|${st.linetype}`);
    }
    expect(seen.size).toBe(NODE_MAX);
    expect(linetypeDash('CONTINUOUS')).toBeUndefined();
    expect(linetypeDash('DASHED')).toBe('10 6');
    expect(linetypeDash('DOT')).toBe('2 6');
    expect(linetypeDash('DASHDOT')).toBe('10 4 2 4');
  });

  it('normalizes and denormalizes 0..1 coordinates across zoom/DPI changes', () => {
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(1.8)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);

    const pt = normalizePoint(250, 500, 1000, 1000);
    expect(pt).toEqual({ x: 0.25, y: 0.5 });

    // At 2x zoom/DPI, normalized coordinates map to exact doubled pixel positions
    expect(denormalizePoint(pt, 2000, 2000)).toEqual({ x: 500, y: 1000 });
  });
});

describe('applyPidEdit reducer', () => {
  it('adds, updates, and removes documents with cascading cleanup', () => {
    let state = emptyPidStudio();
    state = applyPidEdit(state, { change: 'addDocument', document: doc1 });
    state = applyPidEdit(state, { change: 'addDocument', document: doc2 });
    state = applyPidEdit(state, { change: 'updateDocument', id: 'doc-1', patch: { name: 'PID-101-RevB.pdf' } });
    expect(state.documents[0].name).toBe('PID-101-RevB.pdf');

    const bm1: PidBookmark = { id: 'bm-1', label: 'Pump', docId: 'doc-1', page: 1, x: 0.3, y: 0.4, zoom: 1.5 };
    const qlFromDoc2ToDoc1: PidQuickLink = {
      id: 'ql-1',
      docId: 'doc-2',
      page: 1,
      x: 0.1,
      y: 0.2,
      label: 'To PID-101',
      targetBookmarkId: 'bm-1',
    };
    const mk1: PidMarkup = {
      id: 'm-1',
      docId: 'doc-1',
      page: 1,
      kind: 'node-highlight',
      color: NODE_COLORS[0],
      points: [
        { x: -0.2, y: 0.5 },
        { x: 1.5, y: 0.5 },
      ],
      layer: 'nodes',
    };
    const pin1: PidPhaPin = {
      id: 'p-1',
      docId: 'doc-1',
      page: 1,
      x: 0.4,
      y: 0.6,
      pinMode: 'cause',
      nodeId: 'n1',
      deviationId: 'd1',
      scenarioId: 's1',
      label: 'C-1',
    };

    state = applyPidEdit(state, { change: 'addBookmark', bookmark: bm1 });
    state = applyPidEdit(state, { change: 'addQuickLink', quickLink: qlFromDoc2ToDoc1 });
    state = applyPidEdit(state, { change: 'addMarkup', markup: mk1 });
    state = applyPidEdit(state, { change: 'addPin', pin: pin1 });

    // Clamped markup points on add
    expect(state.markups[0].points).toEqual([
      { x: 0, y: 0.5 },
      { x: 1, y: 0.5 },
    ]);

    // Removing doc-1 cascades to markups, bookmarks, pins, and quick links targeting doc-1's bookmarks
    state = applyPidEdit(state, { change: 'removeDocument', id: 'doc-1' });
    expect(state.documents.map((d) => d.id)).toEqual(['doc-2']);
    expect(state.markups).toHaveLength(0);
    expect(state.bookmarks).toHaveLength(0);
    expect(state.quickLinks).toHaveLength(0);
    expect(state.pins).toHaveLength(0);
  });

  it('toggles layers and filters markupsOnPage accordingly', () => {
    let state = emptyPidStudio();
    state = applyPidEdit(state, {
      change: 'addMarkup',
      markup: {
        id: 'm-node',
        docId: 'doc-1',
        page: 1,
        kind: 'node-highlight',
        color: NODE_COLORS[0],
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.2, y: 0.2 },
        ],
        layer: defaultLayerForKind('node-highlight'),
      },
    });
    state = applyPidEdit(state, {
      change: 'addMarkup',
      markup: {
        id: 'm-flow',
        docId: 'doc-1',
        page: 1,
        kind: 'flow-arrow',
        color: '#0f6cbd',
        points: [
          { x: 0.3, y: 0.3 },
          { x: 0.5, y: 0.3 },
        ],
        layer: defaultLayerForKind('flow-arrow'),
      },
    });

    expect(markupsOnPage(state, 'doc-1', 1)).toHaveLength(2);

    state = applyPidEdit(state, { change: 'toggleLayer', layer: 'nodes' });
    expect(state.layers.nodes).toBe(false);
    expect(markupsOnPage(state, 'doc-1', 1).map((m) => m.id)).toEqual(['m-flow']);
    expect(markupsOnPage(state, 'doc-1', 1, { includeHidden: true })).toHaveLength(2);

    // Clear only flow layer on page 1
    state = applyPidEdit(state, { change: 'clearPageMarkups', docId: 'doc-1', page: 1, layer: 'flow' });
    expect(state.markups.map((m) => m.id)).toEqual(['m-node']);
  });

  it('manages bookmarks, quick links, and jump resolution', () => {
    let state = emptyPidStudio();
    const bm: PidBookmark = {
      id: 'bm-feed',
      label: 'P&ID-102 Feed Tie-In',
      docId: 'doc-2',
      page: 2,
      x: 0.15,
      y: 0.85,
      zoom: 2,
    };
    const ql: PidQuickLink = {
      id: 'ql-feed',
      docId: 'doc-1',
      page: 1,
      x: 0.92,
      y: 0.5,
      label: 'To P&ID-102 (Feed)',
      targetBookmarkId: 'bm-feed',
    };
    state = applyPidEdit(state, { change: 'addBookmark', bookmark: bm });
    state = applyPidEdit(state, { change: 'addQuickLink', quickLink: ql });

    expect(findBookmark(state, 'bm-feed')?.label).toBe('P&ID-102 Feed Tie-In');
    expect(quickLinksOnPage(state, 'doc-1', 1)).toHaveLength(1);
    expect(resolveQuickLink(state, 'ql-feed')).toEqual(bookmarkToViewport(bm));

    // Removing the target bookmark cleans up dangling quick links
    state = applyPidEdit(state, { change: 'removeBookmark', id: 'bm-feed' });
    expect(state.quickLinks).toHaveLength(0);
    expect(resolveQuickLink(state, 'ql-feed')).toBeNull();
  });

  it('creates, updates, filters, and labels PHA pins', () => {
    let state = emptyPidStudio();
    expect(nextPinLabel(state.pins, 'cause')).toBe('C-1');
    expect(nextPinLabel(state.pins, 'consequence')).toBe('Q-1');

    state = applyPidEdit(state, {
      change: 'addPin',
      pin: {
        id: 'pin-1',
        docId: 'doc-1',
        page: 1,
        x: 0.25,
        y: 0.75,
        pinMode: 'cause',
        nodeId: 'node-1',
        deviationId: 'dev-1',
        scenarioId: 'scen-1',
        label: '1.1.1',
      },
    });
    state = applyPidEdit(state, {
      change: 'addPin',
      pin: {
        id: 'pin-2',
        docId: 'doc-1',
        page: 2,
        x: 0.5,
        y: 0.5,
        pinMode: 'consequence',
        nodeId: 'node-2',
        deviationId: 'dev-2',
        scenarioId: 'scen-2',
        label: '2.1.1',
      },
    });

    expect(nextPinLabel(state.pins, 'cause')).toBe('C-2');
    expect(pinsOnPage(state, 'doc-1', 1).map((p) => p.id)).toEqual(['pin-1']);
    expect(pinsForNode(state, 'node-2').map((p) => p.id)).toEqual(['pin-2']);
    expect(pinsForScenario(state, 'scen-1').map((p) => p.id)).toEqual(['pin-1']);
    expect(pinToViewport(state.pins[0], 1.75)).toEqual({
      docId: 'doc-1',
      page: 1,
      x: 0.25,
      y: 0.75,
      zoom: 1.75,
    });

    state = applyPidEdit(state, { change: 'updatePin', id: 'pin-1', patch: { label: '1.1.2' } });
    expect(state.pins[0].label).toBe('1.1.2');

    state = applyPidEdit(state, { change: 'removePin', id: 'pin-1' });
    expect(state.pins).toHaveLength(1);
  });
});

describe('navigation history (back / forward jumps)', () => {
  it('records jumps, navigates back/forward, and trims forward branch on new jump', () => {
    const v1 = { docId: 'doc-1', page: 1, x: 0.5, y: 0.5, zoom: 1 };
    const v2 = { docId: 'doc-2', page: 1, x: 0.2, y: 0.8, zoom: 1.5 };
    const v3 = { docId: 'doc-2', page: 2, x: 0.7, y: 0.3, zoom: 2 };
    const v4 = { docId: 'doc-1', page: 3, x: 0.1, y: 0.1, zoom: 1.25 };

    let h = emptyNavHistory(v1);
    expect(canGoBack(h)).toBe(false);
    expect(canGoForward(h)).toBe(false);

    // Pushing identical viewport is a no-op
    h = pushJump(h, v1);
    expect(h.entries).toHaveLength(1);

    h = pushJump(h, v2);
    h = pushJump(h, v3);
    expect(canGoBack(h)).toBe(true);
    expect(currentViewport(h)).toEqual(v3);

    const b1 = goBack(h);
    expect(b1.target).toEqual(v2);
    h = b1.history;
    expect(canGoForward(h)).toBe(true);

    const f1 = goForward(h);
    expect(f1.target).toEqual(v3);
    h = f1.history;

    // Step back to v2, then jump to v4 -> v3 is trimmed
    h = goBack(h).history;
    h = pushJump(h, v4);
    expect(canGoForward(h)).toBe(false);
    expect(h.entries).toEqual([v1, v2, v4]);
  });

  it('caps navigation history at MAX_NAV_HISTORY', () => {
    let h = emptyNavHistory();
    for (let i = 1; i <= MAX_NAV_HISTORY + 10; i++) {
      h = pushJump(h, { docId: 'doc-1', page: i, x: 0.5, y: 0.5, zoom: 1 });
    }
    expect(h.entries).toHaveLength(MAX_NAV_HISTORY);
    expect(h.index).toBe(MAX_NAV_HISTORY - 1);
  });
});

describe('revision cloud path generator', () => {
  it('generates a closed SVG arc path for valid 2-point bounds and empty for degenerate boxes', () => {
    expect(buildRevisionCloudPath([{ x: 0.1, y: 0.1 }], 1000, 800)).toBe('');
    expect(
      buildRevisionCloudPath(
        [
          { x: 0.1, y: 0.1 },
          { x: 0.101, y: 0.101 },
        ],
        1000,
        800,
      ),
    ).toBe('');
    const d = buildRevisionCloudPath(
      [
        { x: 0.1, y: 0.1 },
        { x: 0.4, y: 0.3 },
      ],
      1000,
      800,
    );
    expect(d.startsWith('M 100.0 80.0')).toBe(true);
    expect(d.includes('A ')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
  });
});

describe('sub-row pin targets and labels', () => {
  it('lists multi-consequence scenarios as "<ref> <cause> → <consequence>" pointing at scenario ids', () => {
    const entries = subrowStudy();
    const index = buildIndex(entries);
    const targets = pinTargets(entries, index);

    expect(targets.map((t) => [t.scenarioId, t.ref, t.label])).toEqual([
      ['s1a', '1.1.1a', '1.1.1a Level transmitter reads low → Drum overfills'],
      ['s1b', '1.1.1b', '1.1.1b Level transmitter reads low → Relief valve lifts to flare'],
      ['s1c', '1.1.1c', '1.1.1c Level transmitter reads low → Liquid carry-over to compressor'],
      ['s2', '1.1.2', '1.1.2 Outlet valve fails closed → Drum overfills'],
      ['l1', '1.2.1', '1.2.1 Legacy cause wording → Legacy consequence'],
    ]);
    // Blank cause (c3 / s3) is excluded from numbered targets
    expect(targets.some((t) => t.scenarioId === 's3')).toBe(false);
    // Node filter narrows targets cleanly
    expect(pinTargets(entries, index, 'n1')).toHaveLength(5);
    expect(pinTargets(entries, index, 'missing-node')).toEqual([]);
    // A cause pin offers each cause once; a consequence pin offers the consequences.
    expect(pinChoices(targets, 'cause')).toEqual([
      { scenarioId: 's1a', label: '1.1.1 Level transmitter reads low' },
      { scenarioId: 's2', label: '1.1.2 Outlet valve fails closed' },
      { scenarioId: 'l1', label: '1.2.1 Legacy cause wording' },
    ]);
    expect(pinChoices(targets, 'consequence')[1]).toEqual({ scenarioId: 's1b', label: '1.1.1b Relief valve lifts to flare' });
  });

  it('describes pins from parent cause wording (never blank scenario.text) and handles deleted/unnumbered scenarios', () => {
    const entries = subrowStudy();
    const index = buildIndex(entries);
    const byId = pinTargetMap(entries, index);

    expect(pinDescription(entries, { scenarioId: 's1b' }, byId)).toBe(
      '1.1.1b Level transmitter reads low → Relief valve lifts to flare',
    );
    expect(pinDescription(entries, { scenarioId: 's2' }, byId)).toBe(
      '1.1.2 Outlet valve fails closed → Drum overfills',
    );
    expect(pinDescription(entries, { scenarioId: 'l1' }, byId)).toBe(
      '1.2.1 Legacy cause wording → Legacy consequence',
    );
    // Unnumbered blank scenario still falls back safely without crashing
    expect(pinDescription(entries, { scenarioId: 's3' }, byId)).toBe('(no cause) → (no consequence)');
    // Without prebuilt target map, falls back to direct causeWording lookup
    expect(pinDescription(entries, { scenarioId: 's1a' })).toBe('Level transmitter reads low → Drum overfills');
    // Deleted scenario returns undefined
    expect(pinDescription(entries, { scenarioId: 'deleted-scenario' }, byId)).toBeUndefined();
    expect(pinTargetLabel('1.1.1a', '  Pump stops ', ' Flow drops ')).toBe('1.1.1a Pump stops → Flow drops');
  });

  it('resolves livePin nodeId and deviationId from where the scenario currently lives', () => {
    const entries = subrowStudy();
    const stalePin: PidPhaPin = {
      id: 'p1',
      docId: 'doc-1',
      page: 1,
      x: 0.4,
      y: 0.5,
      pinMode: 'consequence',
      nodeId: 'old-node',
      deviationId: 'old-dev',
      scenarioId: 's1b',
      label: 'Q-1',
    };
    const resolved = livePin(entries, stalePin);
    expect(resolved.nodeId).toBe('n1');
    expect(resolved.deviationId).toBe('d1');
    expect(resolved.scenarioId).toBe('s1b');

    // Already up-to-date pin returns the same object reference
    expect(livePin(entries, resolved)).toBe(resolved);

    // Deleted scenario leaves pin unchanged
    const orphan: PidPhaPin = { ...stalePin, scenarioId: 'gone' };
    expect(livePin(entries, orphan)).toBe(orphan);
  });

  it('computeFitPage fits both width and height of a drawing inside a 1366x768 viewport so the bottom edge is visible', async () => {
    const { computeFitPage } = await import('./pid-studio');
    // Typical 1366x768 canvas pane after top bars + drawer (~1090 x 540) with 1100 x 850 landscape drawing
    const vp = { width: 1090, height: 540 };
    const page = { width: 1100, height: 850 };
    const fit = computeFitPage(page, vp);
    expect(fit.zoom).toBeLessThan(1);
    expect(fit.pan.x).toBeGreaterThanOrEqual(0);
    expect(fit.pan.y).toBeGreaterThanOrEqual(0);
    expect(fit.pan.x + page.width * fit.zoom).toBeLessThanOrEqual(vp.width);
    expect(fit.pan.y + page.height * fit.zoom).toBeLessThanOrEqual(vp.height);

    // Tall portrait drawing also fits vertically
    const portrait = { width: 612, height: 792 };
    const pFit = computeFitPage(portrait, vp);
    expect(pFit.pan.y + portrait.height * pFit.zoom).toBeLessThanOrEqual(vp.height);
    expect(pFit.pan.x + portrait.width * pFit.zoom).toBeLessThanOrEqual(vp.width);
  });
});

describe('strokes worth keeping', () => {
  const at = (x: number, y: number) => ({ x, y });
  it('keeps a loop that ends exactly where it starts', () => {
    expect(isStrayStroke([at(0.2, 0.2), at(0.4, 0.2), at(0.4, 0.4), at(0.2, 0.2)])).toBe(false);
  });
  it('drops a click that hardly moved', () => {
    expect(isStrayStroke([at(0.2, 0.2), at(0.202, 0.2)])).toBe(true);
    expect(isStrayStroke([at(0.2, 0.2), at(0.2, 0.2)])).toBe(true);
  });
});

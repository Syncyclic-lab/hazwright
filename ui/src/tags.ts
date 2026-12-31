import { asChance, causeOf, EMPTY_SETUP, KEY, layerInput, notCounted, scientific, setupOf as lopaOf, silFor, type LopaSetup } from './lopa';
import { linkedItems, type Entries, type Entry, type Index } from './model';
import { buildXlsx, XML_DECL, type XlsxCell } from './ooxml';
import { PID_ID, pidStudioOf, type PidStudioData } from './pid-studio';
import { locate, walkScenarios } from './study-walk';

export type TagCategory = 'Relief/PSV' | 'SIS/Interlock' | 'Alarm' | 'BPCS/Control' | 'Valve' | 'Rotating/Fixed Equipment' | 'Other';
export const TAG_CATEGORIES: readonly TagCategory[] = ['Relief/PSV', 'SIS/Interlock', 'Alarm', 'BPCS/Control', 'Valve', 'Rotating/Fixed Equipment', 'Other'] as const;
export type ParsedTag = { normalized: string; prefix: string; loopNumber: string; family: string; category: TagCategory; isInstrumentLoop: boolean };

const setOf = (s: string) => new Set(s.split(' '));
const REJECTED = setOf('SIL LOPA HAZOP PHA ISO IEC API ASME OSHA NFPA ANSI ASTM IEEE NACE EPA DOT REV VER NODE CASE STEP LINE AREA UNIT TIER PART ITEM PAGE FIG TAB SEC REF DOC CAT ZONE RISK PFD RRF MAWP PSIG PSIA BARG BARA KPA MPA GPM SCFM RPM DEG VOL PH NO ID JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC MON TUE WED THU FRI SAT SUN FY QTR');
const RELIEF = setOf('PSV PRV PSE PVRV TSV ERV VRV RD RV');
const SIS = setOf('SIS SIF ESD ESDV SDV HS UZ XZ');
const VALVE = setOf('XV FV LV PV TV AV CV HV ZV UV KV BV GV DV SV MOV SOV AOV POV FCV LCV PCV TCV ACV BDV CKV NRV EFV');
const EQ1 = setOf('P R E V T C K D H B F M S G A W');
const EQN = setOf('TK HX HE EX RX PU CP BL FN AG MX FL SEP COL DR VS ST EQ COMP PUMP');
const OTHER = setOf('BPCS DCS PLC UPS MCC SWG GEN PKG SKD UTL FLR INC');
const ISA_V = setOf('A B D E F G H I J K L M P Q R S T U V W X Y Z');
const ISA_FN = /^(?:[DFQ])?(?:T|IT|IC|C|I|R|RC|E|G|Y|K|A|AH|AL|AHH|ALL|AHL|S|SH|SL|SHH|SLL|SHL|V|CV|SO|SC)$/;

const isIsa = (p: string) => p.length >= 2 && p.length <= 5 && !RELIEF.has(p) && !SIS.has(p) && !EQN.has(p) && !OTHER.has(p) && ISA_V.has(p[0]) && ISA_FN.test(p.slice(1));
const isKnown = (p: string, sep: boolean) => !REJECTED.has(p) && (p.length === 1 ? sep && EQ1.has(p) : RELIEF.has(p) || SIS.has(p) || VALVE.has(p) || EQN.has(p) || OTHER.has(p) || isIsa(p));

function classify(p: string): [TagCategory, boolean] {
  if (RELIEF.has(p)) return ['Relief/PSV', false];
  if (SIS.has(p)) return ['SIS/Interlock', false];
  if (VALVE.has(p)) return ['Valve', /^(?:[FLPTA]V|[FLPTA]CV|XV|ZV)$/.test(p)];
  if (EQ1.has(p) || EQN.has(p)) return ['Rotating/Fixed Equipment', false];
  if (p === 'BPCS' || p === 'DCS' || p === 'PLC') return ['BPCS/Control', false];
  if (isIsa(p)) {
    const r = p.slice(1).replace(/^[DFQ](?=[A-Z])/, '');
    return /^S(?:HH|LL|HL|H|L|O|C)?$/.test(r) ? ['SIS/Interlock', true] : /^A(?:HH|LL|HL|H|L)?$/.test(r) ? ['Alarm', true] : /^(?:CV|V)$/.test(r) ? ['Valve', true] : ['BPCS/Control', true];
  }
  return ['Other', false];
}

const MAX_CACHE = 8192;
const parseCache = new Map<string, ParsedTag>();

export function parseTagLoop(rawTag: string): ParsedTag {
  const hit = parseCache.get(rawTag);
  if (hit) return hit;
  const c = rawTag.trim().toUpperCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-');
  const hc = parseCache.get(c);
  if (hc) { if (parseCache.size < MAX_CACHE) parseCache.set(rawTag, hc); return hc; }
  const m = /^([A-Z]{1,5})-?(\d{2,5})([A-Z]{0,2})$/.exec(c);
  const res: ParsedTag = !m
    ? { normalized: c, prefix: c, loopNumber: '', family: c, category: 'Other', isInstrumentLoop: false }
    : (() => {
        const [, prefix, loopNumber, suf] = m, [category, isInstrumentLoop] = classify(prefix);
        return { normalized: `${prefix}-${loopNumber}${suf}`, prefix, loopNumber, family: `${isInstrumentLoop ? prefix[0] : prefix}-${loopNumber}`, category, isInstrumentLoop };
      })();
  if (parseCache.size >= MAX_CACHE) { const k = parseCache.keys().next().value; if (k !== undefined) parseCache.delete(k); }
  parseCache.set(c, res);
  if (rawTag !== c && parseCache.size < MAX_CACHE) parseCache.set(rawTag, res);
  return res;
}

const NO_TAGS: string[] = [];
const TAG_RE = /(?<![A-Za-z0-9.])([A-Za-z]{1,5})([-_ ])(\d{2,5})([A-Za-z]?(?:\/[A-Za-z])?)(?![A-Za-z0-9])/g;

export function extractTags(text: string): string[] {
  if (!text) return [];
  let seen: Set<string> | null = null, out: string[] | null = null, m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(text)) !== null) {
    const [, rp, sep, num, rs] = m, ex = sep === '-' || sep === '_';
    if (!ex && rp !== rp.toUpperCase()) continue;
    const p = rp.toUpperCase();
    if (!isKnown(p, ex)) continue;
    const s = rs.toUpperCase();
    if (!ex && rs && rs !== s) continue;
    seen ??= new Set(); out ??= [];
    for (const part of s.includes('/') ? s.split('/').filter(Boolean) : [s]) {
      const t = `${p}-${num}${part}`;
      if (!seen.has(t)) { seen.add(t); out.push(t); }
    }
  }
  return out ?? [];
}

const PROTECTIVE_CATEGORIES = new Set<TagCategory>(['Relief/PSV', 'Valve', 'SIS/Interlock', 'Alarm', 'BPCS/Control']);
const LOCATION_PREP_RE = /\b(on|at|in|of)\s+(?:the\s+)?$/i;
const ROTATING_EQ = setOf('P PU PUMP K CP COMP BL FN AG MX');

/**
 * Extracts credited safeguard / IPL device tags from a safeguard or LOPA layer description.
 * When the text names at least one valve, instrument, or relief tag, equipment tags that
 * only appear after location prepositions ("on", "at", "in", "of") are excluded so the
 * protected vessel/equipment (e.g. "PSV-101 relief on V-101") is not credited as a safeguard.
 * Rotating/agitation equipment tags (P, PU, PUMP, K, CP, COMP, BL, FN, AG, MX) after "of"
 * or "of the" are retained because they commonly denote the actuated device (e.g. "stop of P-101").
 */
export function extractSafeguardTags(text: string): string[] {
  if (!text) return [];
  const occurrences: { tag: string; parsed: ParsedTag; afterPrep: boolean }[] = [];
  let hasProtective = false;
  let m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(text)) !== null) {
    const [, rp, sep, num, rs] = m, ex = sep === '-' || sep === '_';
    if (!ex && rp !== rp.toUpperCase()) continue;
    const p = rp.toUpperCase();
    if (!isKnown(p, ex)) continue;
    const s = rs.toUpperCase();
    if (!ex && rs && rs !== s) continue;
    const prep = LOCATION_PREP_RE.exec(text.slice(0, m.index));
    const afterPrep = prep !== null && !(prep[1].toLowerCase() === 'of' && ROTATING_EQ.has(p));
    for (const part of s.includes('/') ? s.split('/').filter(Boolean) : [s]) {
      const tag = `${p}-${num}${part}`;
      const parsed = parseTagLoop(tag);
      if (PROTECTIVE_CATEGORIES.has(parsed.category)) hasProtective = true;
      occurrences.push({ tag, parsed, afterPrep });
    }
  }
  if (!occurrences.length) return [];
  const unprefixed = new Set<string>();
  for (const o of occurrences) if (!o.afterPrep) unprefixed.add(o.tag);
  const seen = new Set<string>(), out: string[] = [];
  for (const o of occurrences) {
    if (hasProtective && o.parsed.category === 'Rotating/Fixed Equipment' && !unprefixed.has(o.tag)) continue;
    if (!seen.has(o.tag)) { seen.add(o.tag); out.push(o.tag); }
  }
  return out;
}

type Slots = { t?: string[]; sg?: string[]; td?: string[]; lopa?: string[]; full?: string[] };
const entrySlots = new WeakMap<object, Slots>();
const pidSlots = new WeakMap<object, string[]>();
const pidRecCache = new WeakMap<object, PidStudioData>();

const bag = (...ps: (string | undefined)[]) => {
  const out: string[] = [];
  for (const s of ps) if (s) for (const t of extractTags(s)) out.push(t);
  return out.length ? out : NO_TAGS;
};
function slotOf(e: Entry, k: keyof Slots): string[] {
  let s = entrySlots.get(e);
  if (!s) entrySlots.set(e, (s = {}));
  return (s[k] ??= k === 't' ? bag(e.text) : k === 'sg' ? (extractSafeguardTags(e.text).length ? extractSafeguardTags(e.text) : NO_TAGS) : k === 'td' ? bag(e.text, e.detail) : k === 'lopa' ? bag(e.text, e.detail, e.values[KEY.event]) : bag(e.text, e.detail, ...Object.values(e.values)));
}
const pidTags = (o: object, a?: string, b?: string) => { let h = pidSlots.get(o); if (!h) pidSlots.set(o, (h = bag(a, b))); return h; };
function getPid(entries: Entries, st?: PidStudioData): PidStudioData {
  if (st) return st;
  const r = entries.get(PID_ID);
  if (!r) return pidStudioOf(entries);
  let h = pidRecCache.get(r);
  if (!h) pidRecCache.set(r, (h = pidStudioOf(entries)));
  return h;
}
const lopaSheets = (entries: Entries) => {
  const out: Entry[] = [];
  for (const e of entries.values()) if (e.kind === 'lopa') out.push(e);
  return out.sort((a, b) => a.position - b.position);
};

export type TagSourceKind = 'node' | 'cause' | 'safeguard' | 'recommendation' | 'lopa' | 'pid';
export type TagCatalogEntry = { tag: string; parsed: ParsedTag; count: number; nodeIds: string[]; inPid: boolean; sources: TagSourceKind[] };

export function buildTagCatalog(entries: Entries, pidState?: PidStudioData): TagCatalogEntry[] {
  const pid = getPid(entries, pidState);
  const map = new Map<string, { parsed: ParsedTag; count: number; nodeIds: Set<string>; inPid: boolean; sources: Set<TagSourceKind> }>();
  const rec = (ts: string[], src: TagSourceKind, nid?: string) => {
    for (const tag of ts) {
      let a = map.get(tag);
      if (!a) map.set(tag, (a = { parsed: parseTagLoop(tag), count: 0, nodeIds: new Set(), inPid: false, sources: new Set() }));
      a.count++; a.sources.add(src);
      if (nid) a.nodeIds.add(nid);
      if (src === 'pid') a.inPid = true;
    }
  };
  const visited = new Set<string>(), items: Entry[] = [], shNode = new Map<string, string | undefined>();
  const nodeOfSh = (sh: Entry) => shNode.has(sh.id) ? shNode.get(sh.id) : (shNode.set(sh.id, causeOf(entries, sh)?.node.id), shNode.get(sh.id));

  for (const e of entries.values()) {
    if (e.kind === 'node') rec(slotOf(e, 'full'), 'node', e.id);
    else if (e.kind === 'deviation') { const n = e.parent ? entries.get(e.parent) : undefined; if (n?.kind === 'node') rec(slotOf(e, 't'), 'node', n.id); }
    else if (e.kind === 'cause' || e.kind === 'scenario') { const nid = locate(entries, e.id)?.node.id; if (nid) rec(slotOf(e, 'full'), 'cause', nid); }
    else if (e.kind === 'link') {
      const it = e.item ? entries.get(e.item) : undefined;
      if (it?.kind !== 'safeguard' && it?.kind !== 'recommendation') continue;
      const nid = e.parent ? locate(entries, e.parent)?.node.id : undefined;
      if (nid) { visited.add(it.id); rec(slotOf(it, 'full'), it.kind, nid); }
    } else if (e.kind === 'safeguard' || e.kind === 'recommendation') items.push(e);
    else if (e.kind === 'lopa') rec(slotOf(e, 'lopa'), 'lopa', nodeOfSh(e));
    else if (e.kind === 'layer' || e.kind === 'modifier') { const sh = e.parent ? entries.get(e.parent) : undefined; if (sh?.kind === 'lopa') rec(slotOf(e, 'td'), 'lopa', nodeOfSh(sh)); }
  }
  for (const it of items) if (!visited.has(it.id)) rec(slotOf(it, 'td'), it.kind as 'safeguard' | 'recommendation');
  for (const m of pid.markups) rec(pidTags(m, m.text), 'pid', m.nodeId);
  for (const b of pid.bookmarks) rec(pidTags(b, b.label, b.notes), 'pid', b.nodeId);
  for (const q of pid.quickLinks) rec(pidTags(q, q.label), 'pid');
  for (const p of pid.pins) rec(pidTags(p, p.label), 'pid', p.nodeId);

  return [...map.entries()].map(([tag, a]) => ({ tag, parsed: a.parsed, count: a.count, nodeIds: [...a.nodeIds], inPid: a.inPid, sources: [...a.sources] }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function suggestTags(query: string, catalog: TagCatalogEntry[], preferredNodeId?: string, limit = 10): TagCatalogEntry[] {
  const nq = query.trim().toUpperCase().replace(/[\s_]+/g, '-'), rq = query.trim().toUpperCase(), cq = nq.replace(/-/g, '');
  const out: { e: TagCatalogEntry; r: number; l: number }[] = [];
  for (const e of catalog) {
    let r = 0;
    if (nq) {
      const ct = e.tag.replace(/-/g, '');
      if (e.tag === nq || ct === cq) r = 0;
      else if (e.tag.startsWith(nq) || ct.startsWith(cq)) r = 1;
      else if (e.tag.includes(nq) || e.parsed.family.includes(nq) || e.parsed.loopNumber.includes(rq) || e.parsed.category.toUpperCase().includes(rq)) r = 2;
      else continue;
    }
    out.push({ e, r, l: preferredNodeId && e.nodeIds.includes(preferredNodeId) ? (e.inPid ? 0 : 1) : e.inPid ? 2 : 3 });
  }
  return out.sort((a, b) => a.r - b.r || a.l - b.l || b.e.count - a.e.count || a.e.tag.localeCompare(b.e.tag)).slice(0, Math.max(0, limit)).map((s) => s.e);
}

export type IndependenceWarningKind = 'duplicate-tag' | 'duplicate-name' | 'shared-loop' | 'cause-ipl-common-cause';
export type IndependenceJustification = { layerId: string; layerName: string; note: string };
export type TagIndependenceWarning = {
  id: string;
  kind: IndependenceWarningKind;
  severity: 'error' | 'warning';
  sheetId: string;
  sheetTitle: string;
  tagOrFamily: string;
  tags: string[];
  family?: string;
  layerIds: string[];
  message: string;
  resolved: boolean;
  justifications: IndependenceJustification[];
};

export const unresolvedIndependenceWarnings = (warnings: readonly TagIndependenceWarning[]): TagIndependenceWarning[] =>
  warnings.filter((w) => !w.resolved);

export const formatIndependenceJustification = (w: TagIndependenceWarning): string =>
  w.justifications.map((j) => (j.layerName ? `${j.layerName}: ${j.note}` : j.note)).join('; ');

/** Two layers with the same key are the same layer: spaces around the name and letter case do not matter. */
export const layerNameKey = (name: string): string => name.trim().toLowerCase();

export function auditLopaSheetTagIndependence(sheet: Entry, causeText: string, index: Index, setup: LopaSetup = EMPTY_SETUP): TagIndependenceWarning[] {
  const out: TagIndependenceWarning[] = [], sheetTitle = sheet.text.trim() || 'Untitled LOPA sheet';
  const cSet = new Set<string>(), cLoops = new Map<string, ParsedTag[]>();
  for (const t of extractTags([causeText, sheet.values[KEY.event] ?? ''].filter(Boolean).join(' '))) {
    const p = parseTagLoop(t); cSet.add(p.normalized);
    if (p.isInstrumentLoop) cLoops.set(p.family, [...(cLoops.get(p.family) ?? []), p]);
  }
  const counted: [Entry, ParsedTag[]][] = [], names = new Map<string, string>(), notes = new Map<string, string>();
  const byTag = new Map<string, [Entry, ParsedTag][]>(), byLoop = new Map<string, [Entry, ParsedTag][]>();
  for (const l of index.childrenOf(sheet.id)) {
    if (l.kind !== 'layer' || notCounted(layerInput(l, setup), setup) !== null) continue;
    const ts = slotOf(l, 'sg').map(parseTagLoop);
    counted.push([l, ts]); names.set(l.id, l.text.trim()); notes.set(l.id, (l.values[KEY.independentNote] ?? '').trim());
    for (const p of ts) {
      byTag.set(p.normalized, [...(byTag.get(p.normalized) ?? []), [l, p]]);
      if (p.isInstrumentLoop) byLoop.set(p.family, [...(byLoop.get(p.family) ?? []), [l, p]]);
    }
  }
  const statusOf = (layerIds: string[]) => {
    const justifications: IndependenceJustification[] = [];
    for (const id of layerIds) {
      const note = notes.get(id) ?? '';
      if (note) justifications.push({ layerId: id, layerName: names.get(id) ?? '', note });
    }
    return { resolved: justifications.length >= Math.max(1, layerIds.length - 1), justifications };
  };
  for (const [tag, us] of byTag) if (us.length >= 2) {
    const layerIds = us.map((u) => u[0].id);
    out.push({
      id: `${sheet.id}:dup:${tag}`, kind: 'duplicate-tag', severity: 'error', sheetId: sheet.id, sheetTitle, tagOrFamily: tag, tags: [tag],
      family: us[0][1].isInstrumentLoop ? us[0][1].family : undefined, layerIds,
      message: `Tag ${tag} is credited in ${us.length} counted IPLs (${us.map((u) => `“${u[0].text.trim()}”`).join(', ')}). A single device cannot be double-counted.`,
      ...statusOf(layerIds),
    });
  }
  // The same name twice is the same double count, unless a tag warning above already names those layers.
  const byName = new Map<string, [Entry, ParsedTag[]][]>();
  for (const c of counted) {
    const name = layerNameKey(c[0].text);
    if (name) byName.set(name, [...(byName.get(name) ?? []), c]);
  }
  for (const [key, us] of byName) if (us.length >= 2) {
    const layerIds = us.map(([l]) => l.id), name = us[0][0].text.trim();
    if (out.some((w) => layerIds.every((id) => w.layerIds.includes(id)))) continue;
    out.push({
      id: `${sheet.id}:name:${key}`, kind: 'duplicate-name', severity: 'error', sheetId: sheet.id, sheetTitle, tagOrFamily: name,
      tags: [...new Set(us.flatMap(([, ts]) => ts.map((p) => p.normalized)))], layerIds,
      message: `“${name}” is counted ${us.length === 2 ? 'twice' : `${us.length} times`} on this sheet. One protection layer cannot be credited more than once.`,
      ...statusOf(layerIds),
    });
  }
  for (const [family, us] of byLoop) {
    const layerIds = [...new Set(us.map((u) => u[0].id))], tags = [...new Set(us.map((u) => u[1].normalized))];
    if (layerIds.length >= 2 && tags.length >= 2) out.push({
      id: `${sheet.id}:loop:${family}`, kind: 'shared-loop', severity: 'warning', sheetId: sheet.id, sheetTitle, tagOrFamily: family, tags, family, layerIds,
      message: `Counted IPLs share ISA instrument loop ${family} (${tags.join(', ')}) across ${layerIds.map((id) => `“${names.get(id) ?? ''}”`).join(', ')}. Verify sensor, logic, and final-element independence.`,
      ...statusOf(layerIds),
    });
  }
  for (const [l, ts] of counted) {
    const exact = new Set<string>(), loops = new Map<string, Set<string>>();
    for (const p of ts) {
      if (cSet.has(p.normalized)) exact.add(p.normalized);
      else if (p.isInstrumentLoop && cLoops.has(p.family)) {
        const s = loops.get(p.family) ?? new Set<string>();
        s.add(p.normalized); for (const cp of cLoops.get(p.family)!) s.add(cp.normalized);
        loops.set(p.family, s);
      }
    }
    const lbl = l.text.trim();
    for (const tag of exact) {
      const p = parseTagLoop(tag);
      out.push({ id: `${sheet.id}:ccf-tag:${l.id}:${tag}`, kind: 'cause-ipl-common-cause', severity: 'error', sheetId: sheet.id, sheetTitle, tagOrFamily: tag, tags: [tag], family: p.isInstrumentLoop ? p.family : undefined, layerIds: [l.id], message: `Common-cause failure: initiating event and counted IPL “${lbl}” both reference ${tag}. An IPL must be independent of the initiating event.`, ...statusOf([l.id]) });
    }
    for (const [family, set] of loops) {
      const tags = [...set];
      out.push({ id: `${sheet.id}:ccf-loop:${l.id}:${family}`, kind: 'cause-ipl-common-cause', severity: 'error', sheetId: sheet.id, sheetTitle, tagOrFamily: family, tags, family, layerIds: [l.id], message: `Common-cause failure: initiating event and counted IPL “${lbl}” share ISA instrument loop ${family} (${tags.join(', ')}).`, ...statusOf([l.id]) });
    }
  }
  return out;
}

export function auditTagIndependence(entries: Entries, index: Index): TagIndependenceWarning[] {
  const setup = lopaOf(entries);
  return lopaSheets(entries).flatMap((sh) => auditLopaSheetTagIndependence(sh, causeOf(entries, sh)?.text ?? '', index, setup));
}

export type SceLinkedNode = { nodeId: string; nodeNumber: number; nodeName: string };
export type SceLinkedCause = { causeId: string; ref: string; text: string; nodeId: string; nodeNumber: number; nodeName: string; deviationId: string; deviationName: string; safeguardText: string };
export type SceLinkedLopa = { sheetId: string; sheetNumber: number; sheetTitle: string; layerId: string; layerName: string; pfd: string; pfdValue: number | null; rrf: number | null; counted: boolean; reason: string | null };
export type SceEntry = { tag: string; parsed: ParsedTag; category: TagCategory; loopFamily: string; nodes: SceLinkedNode[]; causes: SceLinkedCause[]; lopaLayers: SceLinkedLopa[]; safeguardCount: number; lopaIplCount: number; totalLopaCount: number; lowestPfd: number | null; maxRrf: number | null; silBand: string | null; warnings: TagIndependenceWarning[]; warningCount: number; inPid: boolean; performanceStandard: string };

export function suggestedPerformanceStandard(category: TagCategory, maxRrf: number | null): string {
  const sil = maxRrf !== null && maxRrf > 10 ? ` (${silFor(maxRrf)})` : '';
  switch (category) {
    case 'Relief/PSV': return 'API 520 / API 521 / API 576 — Periodic bench test, set-pressure verification, and inlet/outlet isolation lock-open audit.';
    case 'SIS/Interlock': return `IEC 61511${sil} — Proof-test ${sil ? 'full SIF' : 'safety interlock'} loop (sensor, logic solver, final element) per SRS interval and audit bypass controls.`;
    case 'Alarm': return 'ISA-18.2 / IEC 62682 — Verify alarm setpoint, priority, documented operator response time, and annual functional alarm test.';
    case 'BPCS/Control': return 'CCPS LOPA / ISA-84 — Verify loop calibration, control action, and independence from initiating cause (typical max credit 0.1 PFD).';
    case 'Valve': return `API 598 / IEC 61511${sil} — Periodic partial/full stroke test, seat leakage check, and fail-safe actuator verification.`;
    case 'Rotating/Fixed Equipment': return 'API 510 / API 570 / RAGAGEP — Mechanical integrity inspection, condition monitoring, and preventive maintenance schedule.';
    case 'Other': return 'RAGAGEP / Site MI Program — Document inspection, testing, and preventive maintenance (ITPM) interval and acceptance criteria.';
  }
}

export function buildSceRegister(entries: Entries, index: Index, pidState?: PidStudioData): SceEntry[] {
  const pid = getPid(entries, pidState), setup = lopaOf(entries), pidSet = new Set<string>();
  const addP = (ts: string[]) => { for (const t of ts) pidSet.add(t); };
  for (const m of pid.markups) addP(pidTags(m, m.text));
  for (const b of pid.bookmarks) addP(pidTags(b, b.label, b.notes));
  for (const q of pid.quickLinks) addP(pidTags(q, q.label));
  for (const p of pid.pins) addP(pidTags(p, p.label));

  const map = new Map<string, { parsed: ParsedTag; nodes: Map<string, SceLinkedNode>; causes: SceLinkedCause[]; cks: Set<string>; layers: SceLinkedLopa[]; lids: Set<string>; sg: number }>();
  const get = (tag: string) => {
    let a = map.get(tag);
    if (!a) map.set(tag, (a = { parsed: parseTagLoop(tag), nodes: new Map(), causes: [], cks: new Set(), layers: [], lids: new Set(), sg: 0 }));
    return a;
  };
  const nMeta = new Map<string, SceLinkedNode>();
  index.nodes.forEach((n, i) => nMeta.set(n.id, { nodeId: n.id, nodeNumber: i + 1, nodeName: n.text.trim() || `Node ${i + 1}` }));

  for (const slot of walkScenarios(entries, index)) {
    const nf = nMeta.get(slot.node.id)!;
    for (const { link, item } of linkedItems(entries, index, slot.scenario.id, 'safeguard')) {
      for (const tag of slotOf(item, 'sg')) {
        const a = get(tag); a.nodes.set(slot.node.id, nf); a.sg++;
        const ck = `${slot.scenario.id}:${link.id}`;
        if (!a.cks.has(ck)) {
          a.cks.add(ck);
          a.causes.push({
            causeId: slot.scenario.id,
            ref: slot.ref,
            text: slot.causeText.trim() || '(no cause written)',
            nodeId: slot.node.id,
            nodeNumber: nf.nodeNumber,
            nodeName: nf.nodeName,
            deviationId: slot.deviation.id,
            deviationName: slot.deviation.text.trim() || `Deviation ${slot.deviationNumber}`,
            safeguardText: item.text.trim(),
          });
        }
      }
    }
  }

  lopaSheets(entries).forEach((sh, si) => {
    const sn = si + 1, st = sh.text.trim() || `LOPA-${String(sn).padStart(2, '0')}`, ln = nMeta.get(causeOf(entries, sh)?.node.id ?? '');
    for (const l of index.childrenOf(sh.id)) {
      if (l.kind !== 'layer') continue;
      const ts = slotOf(l, 'sg');
      if (!ts.length) continue;
      const inp = layerInput(l, setup), reason = notCounted(inp, setup), pv = asChance(inp.pfd);
      const rrf = pv !== null && pv > 0 ? Number((1 / pv).toPrecision(4)) : null;
      for (const tag of ts) {
        const a = get(tag); if (ln) a.nodes.set(ln.nodeId, ln);
        if (!a.lids.has(l.id)) { a.lids.add(l.id); a.layers.push({ sheetId: sh.id, sheetNumber: sn, sheetTitle: st, layerId: l.id, layerName: l.text.trim(), pfd: inp.pfd.trim(), pfdValue: pv, rrf, counted: reason === null, reason }); }
      }
    }
  });

  const wMap = new Map<string, Map<string, TagIndependenceWarning>>();
  for (const w of auditTagIndependence(entries, index)) for (const t of w.tags) { let m = wMap.get(t); if (!m) wMap.set(t, (m = new Map())); m.set(w.id, w); }

  return [...map.entries()].map(([tag, a]) => {
    let lowestPfd: number | null = null, lopaIplCount = 0;
    for (const l of a.layers) if (l.counted && l.pfdValue !== null) { lopaIplCount++; if (lowestPfd === null || l.pfdValue < lowestPfd) lowestPfd = l.pfdValue; }
    const maxRrf = lowestPfd !== null && lowestPfd > 0 ? Number((1 / lowestPfd).toPrecision(4)) : null;
    const warnings = wMap.has(tag) ? [...wMap.get(tag)!.values()] : [];
    const openWarningCount = unresolvedIndependenceWarnings(warnings).length;
    return {
      tag, parsed: a.parsed, category: a.parsed.category, loopFamily: a.parsed.family,
      nodes: [...a.nodes.values()].sort((x, y) => x.nodeNumber - y.nodeNumber), causes: a.causes, lopaLayers: a.layers,
      safeguardCount: a.sg, lopaIplCount, totalLopaCount: a.layers.length, lowestPfd, maxRrf,
      silBand: maxRrf !== null ? silFor(maxRrf) : null, warnings, warningCount: openWarningCount,
      inPid: pidSet.has(tag), performanceStandard: suggestedPerformanceStandard(a.parsed.category, maxRrf),
    };
  }).sort((a, b) => (b.maxRrf ?? 0) - (a.maxRrf ?? 0) || b.warningCount - a.warningCount || b.lopaIplCount - a.lopaIplCount || b.safeguardCount - a.safeguardCount || a.tag.localeCompare(b.tag));
}

const csv = (v: string | number | null | undefined) => {
  const raw = v == null ? '' : String(v);
  const s = typeof v === 'number' ? raw : /^[ \t\r\n]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const SCE_CSV_HEADERS = ['Tag', 'Category', 'ISA Loop Family', 'In P&ID', 'HAZOP Nodes', 'Linked Causes', 'Safeguard Credits', 'Counted LOPA IPLs', 'Lowest PFD', 'Max RRF', 'SIL Band', 'Independence Warnings', 'Warning Details', 'Suggested Performance / Testing Standard'] as const;

const fmtSceWarn = (w: TagIndependenceWarning) =>
  `[${w.sheetTitle}] ${w.resolved ? `Justified (${formatIndependenceJustification(w)}): ` : ''}${w.message}`;

export const exportSceCsv = (reg: SceEntry[]): string => `${[
  SCE_CSV_HEADERS.map(csv).join(','),
  ...reg.map((r) => [
    r.tag, r.category, r.loopFamily, r.inPid ? 'Yes' : 'No',
    r.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join('; '), r.causes.map((c) => `${c.ref} (${c.text})`).join('; '),
    r.safeguardCount, r.lopaIplCount, r.lowestPfd !== null ? scientific(r.lowestPfd) : '', r.maxRrf !== null ? String(r.maxRrf) : '',
    r.silBand ?? '', r.warningCount, r.warnings.map(fmtSceWarn).join(' | '), r.performanceStandard,
  ].map(csv).join(',')),
].join('\r\n')}\r\n`;

const xf = (nf: number, f: number, fl: number, b: number, al?: string) =>
  `<xf numFmtId="${nf}" fontId="${f}" fillId="${fl}" borderId="${b}" xfId="0"${nf ? ' applyNumberFormat="1"' : ''}${f ? ' applyFont="1"' : ''}${fl ? ' applyFill="1"' : ''}${b ? ' applyBorder="1"' : ''}${al ? ` applyAlignment="1"><alignment ${al}/></xf>` : '/>'}`;
const SCE_STYLES = `${XML_DECL}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.00E+00"/></numFmts><fonts count="4">${[['10', 'FF18212D', ''], ['14', 'FF0F6CBD', '<b/>'], ['10', 'FFFFFFFF', '<b/>'], ['10', 'FF92400E', '<b/>']].map(([sz, c, b]) => `<font>${b}<sz val="${sz}"/><name val="Calibri"/><color rgb="${c}"/></font>`).join('')}</fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${['FF0F6CBD', 'FFF6F8FB', 'FFFEF3C7'].map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/></patternFill></fill>`).join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map((s) => `<${s} style="thin"><color rgb="FFDDE4ED"/></${s}>`).join('')}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">${[xf(0, 0, 0, 0), xf(0, 1, 0, 0), xf(0, 2, 2, 1, 'vertical="center" wrapText="1"'), xf(0, 0, 0, 1, 'vertical="top" wrapText="1"'), xf(0, 0, 3, 1, 'vertical="top" wrapText="1"'), xf(0, 3, 4, 1, 'vertical="top" wrapText="1"'), xf(1, 0, 0, 1, 'vertical="top" horizontal="right"'), xf(164, 0, 0, 1, 'vertical="top" horizontal="right"')].join('')}</cellXfs></styleSheet>`;

export function exportSceXlsx(register: SceEntry[], studyTitle: string): Uint8Array {
  const title = studyTitle.trim() || 'Hazwright Study', c = (v: string | number, s: number): XlsxCell => ({ v, s });
  const sceRows: XlsxCell[][] = [
    [c(`${title} — Safety-Critical Equipment (SCE) Register`, 1)],
    [c(`Total SCE Tags: ${register.length} | Credited in LOPA: ${register.filter((r) => r.lopaIplCount > 0).length} | With Independence Warnings: ${register.filter((r) => r.warningCount > 0).length}`, 0)],
    SCE_CSV_HEADERS.map((h) => c(h, 2)),
    ...register.map((r, idx) => {
      const bs = r.warningCount > 0 ? 5 : idx % 2 ? 4 : 3;
      return [
        c(r.tag, bs), c(r.category, bs), c(r.loopFamily, bs), c(r.inPid ? 'Yes' : 'No', bs),
        c(r.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join('\n'), bs), c(r.causes.map((x) => `${x.ref}: ${x.text}`).join('\n'), bs),
        c(r.safeguardCount, 6), c(r.lopaIplCount, 6), r.lowestPfd !== null ? c(r.lowestPfd, 7) : c('', bs), r.maxRrf !== null ? c(r.maxRrf, 6) : c('', bs),
        c(r.silBand ?? '', bs), c(r.warningCount, r.warningCount > 0 ? 5 : 6), c(r.warnings.map(fmtSceWarn).join('\n'), bs), c(r.performanceStandard, bs),
      ];
    }),
  ];
  const warns = new Map<string, TagIndependenceWarning>();
  for (const r of register) for (const w of r.warnings) warns.set(w.id, w);
  const warnRows: XlsxCell[][] = [
    [c(`${title} — IPL Independence Warnings`, 1)],
    ['LOPA Sheet', 'Type', 'Severity', 'Tag / Loop Family', 'Tags Involved', 'Message'].map((h) => c(h, 2)),
    ...(warns.size ? [...warns.values()].map((w) => [c(w.sheetTitle, w.resolved ? 3 : 5), c(w.kind, w.resolved ? 3 : 5), c(w.resolved ? 'JUSTIFIED' : w.severity.toUpperCase(), w.resolved ? 3 : 5), c(w.tagOrFamily, w.resolved ? 3 : 5), c(w.tags.join(', '), w.resolved ? 3 : 5), c(w.resolved ? `Justified (${formatIndependenceJustification(w)}): ${w.message}` : w.message, w.resolved ? 3 : 5)]) : [[c('No tag or ISA loop independence warnings detected.', 0)]]),
  ];
  return buildXlsx([
    { name: 'SCE Register', rows: sceRows, colWidths: [14, 22, 14, 10, 26, 36, 14, 14, 14, 12, 14, 14, 42, 48], freezeHeader: true, autoFilter: true },
    { name: 'Independence Warnings', rows: warnRows, colWidths: [28, 24, 12, 18, 24, 64], freezeHeader: true, autoFilter: true },
  ], SCE_STYLES, `${title} - SCE Register`);
}

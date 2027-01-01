import { causeOf, EMPTY_SETUP, KEY, layerInput, notCounted, setupOf as lopaOf, type LopaSetup } from './lopa';
import { type Entries, type Entry, type Index } from './model';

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
/** Flame arrestors. By the ISA letters FA would be a flow alarm, but on plants it is the arrestor. */
const FLAME_ARRESTOR = 'FA';
const OTHER = setOf('BPCS DCS PLC UPS MCC SWG GEN PKG SKD UTL FLR INC');
const ISA_V = setOf('A B D E F G H I J K L M P Q R S T U V W X Y Z');
const ISA_FN = /^(?:[DFQ])?(?:T|IT|IC|C|I|R|RC|E|G|Y|K|A|AH|AL|AHH|ALL|AHL|S|SH|SL|SHH|SLL|SHL|V|CV|SO|SC)$/;

const isIsa = (p: string) => p !== FLAME_ARRESTOR && p.length >= 2 && p.length <= 5 && !RELIEF.has(p) && !SIS.has(p) && !EQN.has(p) && !OTHER.has(p) && ISA_V.has(p[0]) && ISA_FN.test(p.slice(1));
const isKnown = (p: string, sep: boolean) => !REJECTED.has(p) && (p.length === 1 ? sep && EQ1.has(p) : RELIEF.has(p) || SIS.has(p) || VALVE.has(p) || EQN.has(p) || OTHER.has(p) || p === FLAME_ARRESTOR || isIsa(p));

function classify(p: string): [TagCategory, boolean] {
  if (RELIEF.has(p)) return ['Relief/PSV', false];
  if (SIS.has(p)) return ['SIS/Interlock', false];
  if (VALVE.has(p)) return ['Valve', /^(?:[FLPTA]V|[FLPTA]CV|XV|ZV)$/.test(p)];
  if (EQ1.has(p) || EQN.has(p) || p === FLAME_ARRESTOR) return ['Rotating/Fixed Equipment', false];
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
 * When the text names at least one valve, instrument, relief or flame arrestor tag, equipment tags that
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
      if (PROTECTIVE_CATEGORIES.has(parsed.category) || p === FLAME_ARRESTOR) hasProtective = true;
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

/** The tags in some words, found once for each record and then remembered. */
export const bag = (...ps: (string | undefined)[]) => {
  const out: string[] = [];
  for (const s of ps) if (s) for (const t of extractTags(s)) out.push(t);
  return out.length ? out : NO_TAGS;
};
export function slotOf(e: Entry, k: keyof Slots): string[] {
  let s = entrySlots.get(e);
  if (!s) entrySlots.set(e, (s = {}));
  return (s[k] ??= k === 't' ? bag(e.text) : k === 'sg' ? (extractSafeguardTags(e.text).length ? extractSafeguardTags(e.text) : NO_TAGS) : k === 'td' ? bag(e.text, e.detail) : k === 'lopa' ? bag(e.text, e.detail, e.values[KEY.event]) : bag(e.text, e.detail, ...Object.values(e.values)));
}
export const lopaSheets = (entries: Entries) => {
  const out: Entry[] = [];
  for (const e of entries.values()) if (e.kind === 'lopa') out.push(e);
  return out.sort((a, b) => a.position - b.position);
};

export type TagSourceKind = 'node' | 'cause' | 'safeguard' | 'recommendation' | 'lopa' | 'pid';
export type TagCatalogEntry = { tag: string; parsed: ParsedTag; count: number; nodeIds: string[]; inPid: boolean; sources: TagSourceKind[] };

/**
 * Tags that start with what was typed, by tag (`psv 2`), by loop (`F-110` finds FIC-110) or by
 * loop number. Ordinary words such as “alarm” or “valve” are not a way to ask for a tag.
 */
export function suggestTags(query: string, catalog: TagCatalogEntry[], preferredNodeId?: string, limit = 10): TagCatalogEntry[] {
  const nq = query.trim().toUpperCase().replace(/[\s_]+/g, '-'), cq = nq.replace(/-/g, '');
  const digits = /^\d+$/.test(nq);
  const out: { e: TagCatalogEntry; r: number; l: number }[] = [];
  for (const e of catalog) {
    let r = 0;
    if (nq) {
      const ct = e.tag.replace(/-/g, '');
      if (e.tag === nq || ct === cq) r = 0;
      else if (e.tag.startsWith(nq) || ct.startsWith(cq)) r = 1;
      else if (e.parsed.family.startsWith(nq) || (digits && e.parsed.loopNumber.startsWith(nq))) r = 2;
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


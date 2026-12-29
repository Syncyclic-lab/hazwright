// Normalized Tag & IPL Independence Registry and Safety-Critical Equipment (SCE) Register.
// Pure logic: no React and no Tauri, so every behavior is unit-testable.
import { strToU8, zipSync } from 'fflate';
import {
  asChance,
  causeOf,
  EMPTY_SETUP,
  KEY,
  layerInput,
  notCounted,
  rowsOf,
  scientific,
  setupOf as lopaOf,
  sheetsOf,
  silFor,
  type LopaSetup,
} from './lopa';
import { buildIndex, linkedItems, type Entries, type Entry, type Index } from './model';
import { pidStudioOf, type PidStudioData } from './pid-studio';

// ---- Categories & ISA-5.1 Tag Parsing ----

export type TagCategory =
  | 'Relief/PSV'
  | 'SIS/Interlock'
  | 'Alarm'
  | 'BPCS/Control'
  | 'Valve'
  | 'Rotating/Fixed Equipment'
  | 'Other';

export const TAG_CATEGORIES: readonly TagCategory[] = [
  'Relief/PSV',
  'SIS/Interlock',
  'Alarm',
  'BPCS/Control',
  'Valve',
  'Rotating/Fixed Equipment',
  'Other',
] as const;

export type ParsedTag = {
  normalized: string;
  prefix: string;
  loopNumber: string;
  family: string;
  category: TagCategory;
  /** True when the tag belongs to an ISA-5.1 measured-variable instrument loop. */
  isInstrumentLoop: boolean;
};

/** Non-tag prefixes (standards, study refs, units, dates, generic words) to reject. */
const REJECTED_PREFIXES = new Set([
  'SIL',
  'LOPA',
  'HAZOP',
  'PHA',
  'ISO',
  'IEC',
  'API',
  'ASME',
  'OSHA',
  'NFPA',
  'ANSI',
  'ASTM',
  'IEEE',
  'NACE',
  'EPA',
  'DOT',
  'REV',
  'VER',
  'NODE',
  'CASE',
  'STEP',
  'LINE',
  'AREA',
  'UNIT',
  'TIER',
  'PART',
  'ITEM',
  'PAGE',
  'FIG',
  'TAB',
  'SEC',
  'REF',
  'DOC',
  'CAT',
  'ZONE',
  'RISK',
  'PFD',
  'RRF',
  'MAWP',
  'PSIG',
  'PSIA',
  'BARG',
  'BARA',
  'KPA',
  'MPA',
  'GPM',
  'SCFM',
  'RPM',
  'DEG',
  'VOL',
  'PH',
  'NO',
  'ID',
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
  'MON',
  'TUE',
  'WED',
  'THU',
  'FRI',
  'SAT',
  'SUN',
  'FY',
  'QTR',
]);

const RELIEF_PREFIXES = new Set([
  'PSV',
  'PRV',
  'PSE',
  'PVRV',
  'TSV',
  'ERV',
  'VRV',
  'RD',
  'RV',
]);

const SIS_EXACT_PREFIXES = new Set([
  'SIS',
  'SIF',
  'ESD',
  'ESDV',
  'SDV',
  'HS',
  'UZ',
  'XZ',
]);

const VALVE_EXACT_PREFIXES = new Set([
  'XV',
  'FV',
  'LV',
  'PV',
  'TV',
  'AV',
  'CV',
  'HV',
  'ZV',
  'UV',
  'KV',
  'BV',
  'GV',
  'DV',
  'SV',
  'MOV',
  'SOV',
  'AOV',
  'POV',
  'FCV',
  'LCV',
  'PCV',
  'TCV',
  'ACV',
  'BDV',
  'CKV',
  'NRV',
]);

const SINGLE_LETTER_EQUIPMENT = new Set([
  'P', // Pump
  'R', // Reactor
  'E', // Heat Exchanger
  'V', // Vessel
  'T', // Tower / Tank
  'C', // Compressor / Column
  'K', // Compressor
  'D', // Drum
  'H', // Heater
  'B', // Blower / Boiler
  'F', // Furnace / Filter
  'M', // Mixer / Motor
  'S', // Separator / Scrubber
  'G', // Generator
  'A', // Agitator
  'W', // Scrubber / Weigher
]);

const MULTI_LETTER_EQUIPMENT = new Set([
  'TK',
  'HX',
  'HE',
  'EX',
  'RX',
  'PU',
  'CP',
  'BL',
  'FN',
  'AG',
  'MX',
  'FL',
  'SEP',
  'COL',
  'DR',
  'VS',
  'ST',
  'EQ',
  'COMP',
  'PUMP',
]);

const OTHER_KNOWN_PREFIXES = new Set([
  'BPCS',
  'DCS',
  'PLC',
  'UPS',
  'MCC',
  'SWG',
  'GEN',
  'PKG',
  'SKD',
  'UTL',
  'FLR',
  'INC',
]);

/** ISA-5.1 first letters (measured/initiating variables). */
const ISA_VARIABLES = new Set([
  'A', // Analysis
  'B', // Burner / Combustion
  'D', // Density
  'E', // Voltage
  'F', // Flow
  'G', // Gauging
  'H', // Hand
  'I', // Current
  'J', // Power
  'K', // Time
  'L', // Level
  'M', // Moisture
  'P', // Pressure
  'Q', // Quantity
  'R', // Radiation
  'S', // Speed
  'T', // Temperature
  'U', // Multivariable
  'V', // Vibration
  'W', // Weight / Force
  'X', // Unclassified (e.g. XV, XY)
  'Y', // Event / State
  'Z', // Position
]);

/**
 * Valid ISA-5.1 instrument function suffixes after the measured variable (and optional modifier D/F/Q/K/J/S):
 * - Transmitters/Controllers/Indicators/Recorders/Elements/Gauges/Relays: T, IT, IC, C, I, R, RC, E, G, Y, K, Q
 * - Alarms: A, AH, AL, AHH, ALL, AHL
 * - Switches/Trips: S, SH, SL, SHH, SLL, SHL
 * - Valves: V, CV
 */
const ISA_FUNCTION_RE =
  /^(?:[DFQ])?(?:T|IT|IC|C|I|R|RC|E|G|Y|K|A|AH|AL|AHH|ALL|AHL|S|SH|SL|SHH|SLL|SHL|V|CV|SO|SC)$/;

function isIsaInstrumentPrefix(prefix: string): boolean {
  if (prefix.length < 2 || prefix.length > 5) return false;
  if (RELIEF_PREFIXES.has(prefix) || SIS_EXACT_PREFIXES.has(prefix) || MULTI_LETTER_EQUIPMENT.has(prefix)) {
    return false;
  }
  if (OTHER_KNOWN_PREFIXES.has(prefix)) return false;
  const first = prefix[0];
  if (!ISA_VARIABLES.has(first)) return false;
  const rest = prefix.slice(1);
  return ISA_FUNCTION_RE.test(rest);
}

function isKnownTagPrefix(prefix: string, hasHyphenOrUnderscore: boolean): boolean {
  if (REJECTED_PREFIXES.has(prefix)) return false;
  if (prefix.length === 1) {
    // Single-letter equipment tags require an explicit hyphen/underscore (e.g., P-101, R-201, E-302)
    // to avoid false positives on English words like "a 100" or "P 20".
    return hasHyphenOrUnderscore && SINGLE_LETTER_EQUIPMENT.has(prefix);
  }
  if (
    RELIEF_PREFIXES.has(prefix) ||
    SIS_EXACT_PREFIXES.has(prefix) ||
    VALVE_EXACT_PREFIXES.has(prefix) ||
    MULTI_LETTER_EQUIPMENT.has(prefix) ||
    OTHER_KNOWN_PREFIXES.has(prefix)
  ) {
    return true;
  }
  return isIsaInstrumentPrefix(prefix);
}

function classifyPrefix(prefix: string): { category: TagCategory; isInstrumentLoop: boolean } {
  if (RELIEF_PREFIXES.has(prefix)) {
    return { category: 'Relief/PSV', isInstrumentLoop: false };
  }
  if (SIS_EXACT_PREFIXES.has(prefix)) {
    return { category: 'SIS/Interlock', isInstrumentLoop: false };
  }
  if (VALVE_EXACT_PREFIXES.has(prefix)) {
    // Control valves like FV-401, LV-101, PV-101, TV-101, FCV-101, LCV-101, PCV-101, TCV-101
    // participate in ISA-5.1 measured-variable loops (F-401, L-101, etc.).
    const isLoopValve = /^(?:[FLPTA]V|[FLPTA]CV|XV|ZV)$/.test(prefix);
    return { category: 'Valve', isInstrumentLoop: isLoopValve };
  }
  if (SINGLE_LETTER_EQUIPMENT.has(prefix) || MULTI_LETTER_EQUIPMENT.has(prefix)) {
    return { category: 'Rotating/Fixed Equipment', isInstrumentLoop: false };
  }
  if (prefix === 'BPCS' || prefix === 'DCS' || prefix === 'PLC') {
    return { category: 'BPCS/Control', isInstrumentLoop: false };
  }
  if (isIsaInstrumentPrefix(prefix)) {
    const rest = prefix.slice(1).replace(/^[DFQ](?=[A-Z])/, '');
    // Switches & interlocks: *S, *SH, *SL, *SHH, *SLL, *SHL, *SO, *SC (e.g., LSHH-110, PSHH-204, ZSO-101)
    if (/^S(?:HH|LL|HL|H|L|O|C)?$/.test(rest)) {
      return { category: 'SIS/Interlock', isInstrumentLoop: true };
    }
    // Alarms: *A, *AH, *AL, *AHH, *ALL, *AHL (e.g., LAHH-101, PAH-204)
    if (/^A(?:HH|LL|HL|H|L)?$/.test(rest)) {
      return { category: 'Alarm', isInstrumentLoop: true };
    }
    // Valves: *V, *CV
    if (/^(?:CV|V)$/.test(rest)) {
      return { category: 'Valve', isInstrumentLoop: true };
    }
    // Transmitters, controllers, indicators, elements, recorders, gauges, relays
    return { category: 'BPCS/Control', isInstrumentLoop: true };
  }
  return { category: 'Other', isInstrumentLoop: false };
}

/**
 * Parse a plant equipment or instrument tag into its normalized form, ISA-5.1 loop family,
 * and equipment/instrument category.
 *
 * Examples:
 * - `LT-101`, `LIC-101`, `LAHH-101`, `LSHH-101` -> family `"L-101"`
 * - `PT-204`, `PIC-204`, `PAH-204` -> family `"P-204"`
 * - `PSV 204` -> normalized `"PSV-204"`, family `"PSV-204"`, category `'Relief/PSV'`
 * - `P-101A` -> normalized `"P-101A"`, family `"P-101"`, category `'Rotating/Fixed Equipment'`
 */
export function parseTagLoop(rawTag: string): ParsedTag {
  const cleaned = rawTag.trim().toUpperCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-');
  const match = /^([A-Z]{1,5})-?(\d{2,5})([A-Z]{0,2})$/.exec(cleaned);
  if (!match) {
    return {
      normalized: cleaned,
      prefix: cleaned,
      loopNumber: '',
      family: cleaned,
      category: 'Other',
      isInstrumentLoop: false,
    };
  }
  const [, prefix, loopNumber, suffix] = match;
  const normalized = `${prefix}-${loopNumber}${suffix}`;
  const { category, isInstrumentLoop } = classifyPrefix(prefix);

  // ISA-5.1 loop family: first measured variable letter + '-' + loopNumber (e.g. L-101, P-204).
  // Non-loop equipment/relief/SIS tags keep prefix + '-' + loopNumber (e.g. PSV-204, P-101, SIS-101).
  const family = isInstrumentLoop ? `${prefix[0]}-${loopNumber}` : `${prefix}-${loopNumber}`;

  return {
    normalized,
    prefix,
    loopNumber,
    family,
    category,
    isInstrumentLoop,
  };
}

// Match candidate tags:
// - Optional boundary: not preceded by letter, digit, or dot (prevents matching `1E-05` or mid-word)
// - Prefix: 1-5 letters
// - Separator: `-`, `_`, or single space
// - Number: 2-5 digits
// - Optional trailing letter suffix (e.g. A, B) plus optional `/B` redundancy expansion (e.g. P-101A/B)
// - Trailing boundary: not followed by letter or digit
const TAG_CANDIDATE_RE =
  /(?<![A-Za-z0-9.])([A-Za-z]{1,5})([-_ ])(\d{2,5})([A-Za-z]?(?:\/[A-Za-z])?)(?![A-Za-z0-9])/g;

/**
 * Extract and normalize plant equipment and instrument tags from free text.
 * Handles hyphens, underscores, and spaces (e.g., `"PSV 204"` -> `"PSV-204"`),
 * expands redundant train suffixes (e.g., `"P-101A/B"` -> `["P-101A", "P-101B"]`),
 * and avoids false positives on plain English words, dates, standards, and numbers.
 */
export function extractTags(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  TAG_CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_CANDIDATE_RE.exec(text)) !== null) {
    const [, rawPrefix, sep, num, rawSuffix] = match;
    const hasExplicitSep = sep === '-' || sep === '_';

    // When separated by a space (no hyphen/underscore), require uppercase prefix so common
    // lowercase English words like "at 100", "in 200", "as 10", "is 50" never false-match.
    if (!hasExplicitSep && rawPrefix !== rawPrefix.toUpperCase()) {
      continue;
    }

    const prefix = rawPrefix.toUpperCase();
    if (!isKnownTagPrefix(prefix, hasExplicitSep)) {
      continue;
    }

    // Avoid matching scientific notation or decimal numbers followed by unit letters
    // (already guarded by lookbehind, plus guard suffix like "100A" only when uppercase if space-sep)
    const suffixClean = rawSuffix.toUpperCase();
    if (!hasExplicitSep && rawSuffix && rawSuffix !== suffixClean) {
      continue;
    }

    const addTag = (tag: string) => {
      if (!seen.has(tag)) {
        seen.add(tag);
        out.push(tag);
      }
    };

    if (suffixClean.includes('/')) {
      const parts = suffixClean.split('/').filter(Boolean);
      for (const part of parts) {
        addTag(`${prefix}-${num}${part}`);
      }
    } else {
      addTag(`${prefix}-${num}${suffixClean}`);
    }
  }

  return out;
}

// ---- Tag Catalog & Autocomplete Suggestions ----

export type TagSourceKind = 'node' | 'cause' | 'safeguard' | 'recommendation' | 'lopa' | 'pid';

export type TagCatalogEntry = {
  tag: string;
  parsed: ParsedTag;
  count: number;
  nodeIds: string[];
  inPid: boolean;
  sources: TagSourceKind[];
};

/**
 * Collect all normalized tags across HAZOP nodes, causes, safeguards, recommendations,
 * LOPA sheets/layers/modifiers, and P&ID Studio markups/bookmarks/quickLinks/pins.
 */
export function buildTagCatalog(entries: Entries, pidState?: PidStudioData): TagCatalogEntry[] {
  const index = buildIndex(entries);
  const pid = pidState ?? pidStudioOf(entries);

  type Acc = {
    parsed: ParsedTag;
    count: number;
    nodeIds: Set<string>;
    inPid: boolean;
    sources: Set<TagSourceKind>;
  };
  const map = new Map<string, Acc>();

  const recordText = (text: string | undefined, source: TagSourceKind, nodeId?: string) => {
    if (!text) return;
    for (const tag of extractTags(text)) {
      let acc = map.get(tag);
      if (!acc) {
        acc = {
          parsed: parseTagLoop(tag),
          count: 0,
          nodeIds: new Set<string>(),
          inPid: false,
          sources: new Set<TagSourceKind>(),
        };
        map.set(tag, acc);
      }
      acc.count += 1;
      acc.sources.add(source);
      if (nodeId) acc.nodeIds.add(nodeId);
      if (source === 'pid') acc.inPid = true;
    }
  };

  const recordValues = (values: Record<string, string>, source: TagSourceKind, nodeId?: string) => {
    for (const val of Object.values(values)) {
      if (val) recordText(val, source, nodeId);
    }
  };

  // Track which safeguard/recommendation items were seen via cause links so we also catch unlinked ones.
  const visitedItems = new Set<string>();

  for (const node of index.nodes) {
    recordText(node.text, 'node', node.id);
    recordText(node.detail, 'node', node.id);
    recordValues(node.values, 'node', node.id);

    for (const dev of index.childrenOf(node.id)) {
      if (dev.kind !== 'deviation') continue;
      recordText(dev.text, 'node', node.id);

      for (const scenario of index.childrenOf(dev.id)) {
        if (scenario.kind !== 'scenario') continue;
        recordText(scenario.text, 'cause', node.id);
        recordText(scenario.detail, 'cause', node.id);
        recordValues(scenario.values, 'cause', node.id);

        for (const { item } of linkedItems(entries, index, scenario.id, 'safeguard')) {
          visitedItems.add(item.id);
          recordText(item.text, 'safeguard', node.id);
          recordText(item.detail, 'safeguard', node.id);
          recordValues(item.values, 'safeguard', node.id);
        }
        for (const { item } of linkedItems(entries, index, scenario.id, 'recommendation')) {
          visitedItems.add(item.id);
          recordText(item.text, 'recommendation', node.id);
          recordText(item.detail, 'recommendation', node.id);
          recordValues(item.values, 'recommendation', node.id);
        }
      }
    }
  }

  // Catch any standalone safeguards / recommendations not yet linked to a cause
  for (const sg of index.items.safeguard) {
    if (visitedItems.has(sg.id)) continue;
    recordText(sg.text, 'safeguard');
    recordText(sg.detail, 'safeguard');
  }
  for (const rec of index.items.recommendation) {
    if (visitedItems.has(rec.id)) continue;
    recordText(rec.text, 'recommendation');
    recordText(rec.detail, 'recommendation');
  }

  // LOPA sheets, layers, and modifiers
  for (const sheet of sheetsOf(entries)) {
    const linked = causeOf(entries, sheet);
    const nodeId = linked?.node.id;
    recordText(sheet.text, 'lopa', nodeId);
    recordText(sheet.detail, 'lopa', nodeId);
    recordText(sheet.values[KEY.event], 'lopa', nodeId);

    for (const layer of rowsOf(index, sheet.id, 'layer')) {
      recordText(layer.text, 'lopa', nodeId);
      recordText(layer.detail, 'lopa', nodeId);
    }
    for (const mod of rowsOf(index, sheet.id, 'modifier')) {
      recordText(mod.text, 'lopa', nodeId);
      recordText(mod.detail, 'lopa', nodeId);
    }
  }

  // P&ID Studio markups, bookmarks, quickLinks, and pins
  for (const markup of pid.markups) {
    recordText(markup.text, 'pid', markup.nodeId);
  }
  for (const bookmark of pid.bookmarks) {
    recordText(bookmark.label, 'pid', bookmark.nodeId);
    recordText(bookmark.notes, 'pid', bookmark.nodeId);
  }
  for (const ql of pid.quickLinks) {
    recordText(ql.label, 'pid');
  }
  for (const pin of pid.pins) {
    recordText(pin.label, 'pid', pin.nodeId);
  }

  return [...map.entries()]
    .map(([tag, acc]) => ({
      tag,
      parsed: acc.parsed,
      count: acc.count,
      nodeIds: [...acc.nodeIds],
      inPid: acc.inPid,
      sources: [...acc.sources],
    }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/**
 * Ranked auto-complete suggestions for worksheet and LOPA cells.
 * Prioritizes:
 * 1. Match quality (prefix match over substring match)
 * 2. Current node (`preferredNodeId`)
 * 3. P&ID Studio tags (`inPid`)
 * 4. Study-wide occurrence count
 */
export function suggestTags(
  query: string,
  catalog: TagCatalogEntry[],
  preferredNodeId?: string,
  limit = 10,
): TagCatalogEntry[] {
  const normalizedQuery = query.trim().toUpperCase().replace(/[\s_]+/g, '-');
  const rawQuery = query.trim().toUpperCase();

  type Scored = { entry: TagCatalogEntry; matchRank: number; locality: number };
  const scored: Scored[] = [];

  for (const entry of catalog) {
    let matchRank = 0;
    if (normalizedQuery) {
      const tag = entry.tag;
      const compactTag = tag.replace(/-/g, '');
      const compactQuery = normalizedQuery.replace(/-/g, '');
      if (tag === normalizedQuery || compactTag === compactQuery) {
        matchRank = 0;
      } else if (tag.startsWith(normalizedQuery) || compactTag.startsWith(compactQuery)) {
        matchRank = 1;
      } else if (
        tag.includes(normalizedQuery) ||
        entry.parsed.family.includes(normalizedQuery) ||
        entry.parsed.loopNumber.includes(rawQuery) ||
        entry.parsed.category.toUpperCase().includes(rawQuery)
      ) {
        matchRank = 2;
      } else {
        continue;
      }
    }

    const inPreferredNode = Boolean(preferredNodeId && entry.nodeIds.includes(preferredNodeId));
    // Locality tier (lower is better):
    // 0 = current node + P&ID, 1 = current node, 2 = P&ID, 3 = study-wide
    const locality = inPreferredNode ? (entry.inPid ? 0 : 1) : entry.inPid ? 2 : 3;
    scored.push({ entry, matchRank, locality });
  }

  scored.sort(
    (a, b) =>
      a.matchRank - b.matchRank ||
      a.locality - b.locality ||
      b.entry.count - a.entry.count ||
      a.entry.tag.localeCompare(b.entry.tag),
  );

  return scored.slice(0, Math.max(0, limit)).map((s) => s.entry);
}

// ---- Shared-Tag & Shared-Loop IPL Independence Audit ----

export type IndependenceWarningKind =
  | 'duplicate-tag'
  | 'shared-loop'
  | 'cause-ipl-common-cause';

export type TagIndependenceWarning = {
  id: string;
  kind: IndependenceWarningKind;
  severity: 'error' | 'warning';
  sheetId: string;
  sheetTitle: string;
  /** Primary normalized tag or ISA loop family involved. */
  tagOrFamily: string;
  /** All normalized tags involved in this conflict. */
  tags: string[];
  /** ISA loop family when applicable. */
  family?: string;
  /** Counted LOPA layer IDs involved. */
  layerIds: string[];
  /** Human-readable warning message for UI and exports. */
  message: string;
};

/**
 * Audit a single LOPA sheet for tag & ISA-5.1 loop independence violations.
 * Designed for instant inline warnings inside LopaSheet as well as study-wide audits.
 */
export function auditLopaSheetTagIndependence(
  sheet: Entry,
  causeText: string,
  index: Index,
  setup: LopaSetup = EMPTY_SETUP,
): TagIndependenceWarning[] {
  const warnings: TagIndependenceWarning[] = [];
  const sheetTitle = sheet.text.trim() || 'Untitled LOPA sheet';

  // Collect initiating event tags from linked HAZOP cause + LOPA event field + sheet title.
  const causeCombined = [causeText, sheet.values[KEY.event] ?? '', sheet.text].filter(Boolean).join(' ');
  const causeTags = extractTags(causeCombined).map((t) => parseTagLoop(t));
  const causeTagSet = new Set(causeTags.map((p) => p.normalized));
  const causeLoopMap = new Map<string, ParsedTag[]>();
  for (const p of causeTags) {
    if (!p.isInstrumentLoop) continue;
    const list = causeLoopMap.get(p.family) ?? [];
    list.push(p);
    causeLoopMap.set(p.family, list);
  }

  // Only inspect counted IPL layers (layers that actually take credit in the LOPA sum).
  const allLayers = rowsOf(index, sheet.id, 'layer');
  const countedLayers = allLayers
    .filter((layer) => notCounted(layerInput(layer, setup), setup) === null)
    .map((layer) => ({
      layer,
      parsedTags: extractTags(layer.text).map((t) => parseTagLoop(t)),
    }));

  // (a) Exact duplicate normalized tag across two or more counted IPLs
  const byTag = new Map<string, { layer: Entry; parsed: ParsedTag }[]>();
  for (const item of countedLayers) {
    for (const p of item.parsedTags) {
      const list = byTag.get(p.normalized) ?? [];
      list.push({ layer: item.layer, parsed: p });
      byTag.set(p.normalized, list);
    }
  }

  const duplicateTagPairs = new Set<string>();
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  for (const [tag, uses] of byTag.entries()) {
    if (uses.length < 2) continue;
    const layerIds = uses.map((u) => u.layer.id);
    const layerNames = uses.map((u) => `“${u.layer.text.trim()}”`).join(', ');
    for (let i = 0; i < layerIds.length; i++) {
      for (let j = i + 1; j < layerIds.length; j++) {
        duplicateTagPairs.add(`${tag}::${pairKey(layerIds[i], layerIds[j])}`);
      }
    }
    warnings.push({
      id: `${sheet.id}:dup:${tag}`,
      kind: 'duplicate-tag',
      severity: 'error',
      sheetId: sheet.id,
      sheetTitle,
      tagOrFamily: tag,
      tags: [tag],
      family: uses[0].parsed.isInstrumentLoop ? uses[0].parsed.family : undefined,
      layerIds,
      message: `Tag ${tag} is credited in ${uses.length} counted IPLs (${layerNames}). A single device cannot be double-counted.`,
    });
  }

  // (b) Shared ISA-5.1 instrument loop family across distinct counted IPLs (e.g. LT-101 + LIC-101)
  const byLoop = new Map<string, { layer: Entry; parsed: ParsedTag }[]>();
  for (const item of countedLayers) {
    for (const p of item.parsedTags) {
      if (!p.isInstrumentLoop) continue;
      const list = byLoop.get(p.family) ?? [];
      list.push({ layer: item.layer, parsed: p });
      byLoop.set(p.family, list);
    }
  }

  for (const [family, uses] of byLoop.entries()) {
    // Only flag when at least two distinct counted layers share this loop family
    const uniqueLayerIds = [...new Set(uses.map((u) => u.layer.id))];
    if (uniqueLayerIds.length < 2) continue;

    const uniqueTags = [...new Set(uses.map((u) => u.parsed.normalized))];
    // If every layer only used the exact same single tag, (a) already emitted a duplicate-tag error.
    if (uniqueTags.length < 2) continue;

    const layerNames = uniqueLayerIds
      .map((id) => uses.find((u) => u.layer.id === id)!.layer.text.trim())
      .map((t) => `“${t}”`)
      .join(', ');

    warnings.push({
      id: `${sheet.id}:loop:${family}`,
      kind: 'shared-loop',
      severity: 'warning',
      sheetId: sheet.id,
      sheetTitle,
      tagOrFamily: family,
      tags: uniqueTags,
      family,
      layerIds: uniqueLayerIds,
      message: `Counted IPLs share ISA instrument loop ${family} (${uniqueTags.join(', ')}) across ${layerNames}. Verify sensor, logic, and final-element independence.`,
    });
  }

  // (c) Initiating event (cause) and a counted IPL share the same normalized tag or ISA loop family
  for (const item of countedLayers) {
    const matchedExactTags = new Set<string>();
    const matchedLoops = new Map<string, Set<string>>();

    for (const p of item.parsedTags) {
      if (causeTagSet.has(p.normalized)) {
        matchedExactTags.add(p.normalized);
      } else if (p.isInstrumentLoop && causeLoopMap.has(p.family)) {
        const set = matchedLoops.get(p.family) ?? new Set<string>();
        set.add(p.normalized);
        for (const cp of causeLoopMap.get(p.family)!) set.add(cp.normalized);
        matchedLoops.set(p.family, set);
      }
    }

    for (const tag of matchedExactTags) {
      const parsed = parseTagLoop(tag);
      warnings.push({
        id: `${sheet.id}:ccf-tag:${item.layer.id}:${tag}`,
        kind: 'cause-ipl-common-cause',
        severity: 'error',
        sheetId: sheet.id,
        sheetTitle,
        tagOrFamily: tag,
        tags: [tag],
        family: parsed.isInstrumentLoop ? parsed.family : undefined,
        layerIds: [item.layer.id],
        message: `Common-cause failure: initiating event and counted IPL “${item.layer.text.trim()}” both reference ${tag}. An IPL must be independent of the initiating event.`,
      });
    }

    for (const [family, tagsSet] of matchedLoops.entries()) {
      const tagsList = [...tagsSet];
      warnings.push({
        id: `${sheet.id}:ccf-loop:${item.layer.id}:${family}`,
        kind: 'cause-ipl-common-cause',
        severity: 'error',
        sheetId: sheet.id,
        sheetTitle,
        tagOrFamily: family,
        tags: tagsList,
        family,
        layerIds: [item.layer.id],
        message: `Common-cause failure: initiating event and counted IPL “${item.layer.text.trim()}” share ISA instrument loop ${family} (${tagsList.join(', ')}).`,
      });
    }
  }

  // Silence unused helper warning if no pairs checked
  void duplicateTagPairs;

  return warnings;
}

/**
 * Audit every LOPA scenario in the study for shared-tag and shared-loop IPL independence issues.
 */
export function auditTagIndependence(entries: Entries, index: Index): TagIndependenceWarning[] {
  const setup = lopaOf(entries);
  const warnings: TagIndependenceWarning[] = [];

  for (const sheet of sheetsOf(entries)) {
    const linked = causeOf(entries, sheet);
    const causeText = linked?.cause.text ?? '';
    warnings.push(...auditLopaSheetTagIndependence(sheet, causeText, index, setup));
  }

  return warnings;
}

// ---- Safety-Critical Equipment (SCE) Register ----

export type SceLinkedNode = {
  nodeId: string;
  nodeNumber: number;
  nodeName: string;
};

export type SceLinkedCause = {
  causeId: string;
  ref: string;
  text: string;
  nodeId: string;
  nodeNumber: number;
  nodeName: string;
  deviationId: string;
  deviationName: string;
  safeguardText: string;
};

export type SceLinkedLopa = {
  sheetId: string;
  sheetNumber: number;
  sheetTitle: string;
  layerId: string;
  layerName: string;
  pfd: string;
  pfdValue: number | null;
  rrf: number | null;
  counted: boolean;
  reason: string | null;
};

export type SceEntry = {
  tag: string;
  parsed: ParsedTag;
  category: TagCategory;
  loopFamily: string;
  nodes: SceLinkedNode[];
  causes: SceLinkedCause[];
  lopaLayers: SceLinkedLopa[];
  safeguardCount: number;
  lopaIplCount: number;
  totalLopaCount: number;
  lowestPfd: number | null;
  maxRrf: number | null;
  silBand: string | null;
  warnings: TagIndependenceWarning[];
  warningCount: number;
  inPid: boolean;
  performanceStandard: string;
};

export function suggestedPerformanceStandard(category: TagCategory, maxRrf: number | null): string {
  const sil = maxRrf !== null && maxRrf > 10 ? silFor(maxRrf) : null;
  switch (category) {
    case 'Relief/PSV':
      return 'API 520 / API 521 / API 576 — Periodic bench test, set-pressure verification, and inlet/outlet isolation lock-open audit.';
    case 'SIS/Interlock':
      return sil
        ? `IEC 61511 (${sil}) — Proof-test full SIF loop (sensor, logic solver, final element) per SRS interval and audit bypass controls.`
        : 'IEC 61511 — Proof-test safety interlock loop (sensor, logic solver, final element) per SRS interval and audit bypass controls.';
    case 'Alarm':
      return 'ISA-18.2 / IEC 62682 — Verify alarm setpoint, priority, documented operator response time, and annual functional alarm test.';
    case 'BPCS/Control':
      return 'CCPS LOPA / ISA-84 — Verify loop calibration, control action, and independence from initiating cause (typical max credit 0.1 PFD).';
    case 'Valve':
      return sil
        ? `API 598 / IEC 61511 (${sil}) — Periodic partial/full stroke test, seat leakage check, and fail-safe actuator verification.`
        : 'API 598 / IEC 61511 — Periodic partial/full stroke test, seat leakage check, and fail-safe actuator verification.';
    case 'Rotating/Fixed Equipment':
      return 'API 510 / API 570 / RAGAGEP — Mechanical integrity inspection, condition monitoring, and preventive maintenance schedule.';
    case 'Other':
      return 'RAGAGEP / Site MI Program — Document inspection, testing, and preventive maintenance (ITPM) interval and acceptance criteria.';
  }
}

/**
 * Build a deduplicated Safety-Critical Equipment (SCE) Register for plant reliability
 * and maintenance teams, covering every normalized tag credited in HAZOP safeguards or LOPA IPLs.
 */
export function buildSceRegister(
  entries: Entries,
  index: Index,
  pidState?: PidStudioData,
): SceEntry[] {
  const pid = pidState ?? pidStudioOf(entries);
  const setup = lopaOf(entries);
  const allWarnings = auditTagIndependence(entries, index);

  // Collect P&ID tags for `inPid` badge
  const pidTagSet = new Set<string>();
  const addPidText = (text: string | undefined) => {
    if (!text) return;
    for (const t of extractTags(text)) pidTagSet.add(t);
  };
  for (const m of pid.markups) addPidText(m.text);
  for (const b of pid.bookmarks) {
    addPidText(b.label);
    addPidText(b.notes);
  }
  for (const ql of pid.quickLinks) addPidText(ql.label);
  for (const pin of pid.pins) addPidText(pin.label);

  type Acc = {
    parsed: ParsedTag;
    nodes: Map<string, SceLinkedNode>;
    causes: SceLinkedCause[];
    causeKeys: Set<string>;
    lopaLayers: SceLinkedLopa[];
    lopaLayerIds: Set<string>;
    safeguardCount: number;
  };
  const map = new Map<string, Acc>();

  const ensure = (tag: string): Acc => {
    let acc = map.get(tag);
    if (!acc) {
      acc = {
        parsed: parseTagLoop(tag),
        nodes: new Map(),
        causes: [],
        causeKeys: new Set(),
        lopaLayers: [],
        lopaLayerIds: new Set(),
        safeguardCount: 0,
      };
      map.set(tag, acc);
    }
    return acc;
  };

  // Map nodeId -> { nodeNumber, nodeName }
  const nodeMeta = new Map<string, SceLinkedNode>();
  index.nodes.forEach((node, idx) => {
    nodeMeta.set(node.id, {
      nodeId: node.id,
      nodeNumber: idx + 1,
      nodeName: node.text.trim() || `Node ${idx + 1}`,
    });
  });

  // 1. Collect tags from HAZOP safeguards linked to causes
  index.nodes.forEach((node, nIdx) => {
    const nInfo = nodeMeta.get(node.id)!;
    const deviations = index.childrenOf(node.id).filter((e) => e.kind === 'deviation');
    deviations.forEach((dev, dIdx) => {
      const scenarios = index.childrenOf(dev.id).filter((e) => e.kind === 'scenario');
      scenarios.forEach((scenario, sIdx) => {
        const ref = `${nIdx + 1}.${dIdx + 1}.${sIdx + 1}`;
        for (const { link, item } of linkedItems(entries, index, scenario.id, 'safeguard')) {
          const tags = extractTags(item.text);
          for (const tag of tags) {
            const acc = ensure(tag);
            acc.nodes.set(node.id, nInfo);
            acc.safeguardCount += 1;
            const cKey = `${scenario.id}:${link.id}`;
            if (!acc.causeKeys.has(cKey)) {
              acc.causeKeys.add(cKey);
              acc.causes.push({
                causeId: scenario.id,
                ref,
                text: scenario.text.trim() || '(no cause written)',
                nodeId: node.id,
                nodeNumber: nInfo.nodeNumber,
                nodeName: nInfo.nodeName,
                deviationId: dev.id,
                deviationName: dev.text.trim() || `Deviation ${dIdx + 1}`,
                safeguardText: item.text.trim(),
              });
            }
          }
        }
      });
    });
  });

  // 2. Collect tags from LOPA IPL layers
  const sheets = sheetsOf(entries);
  sheets.forEach((sheet, sIdx) => {
    const sheetNumber = sIdx + 1;
    const sheetTitle = sheet.text.trim() || `LOPA-${String(sheetNumber).padStart(2, '0')}`;
    const linked = causeOf(entries, sheet);
    const linkedNode = linked ? nodeMeta.get(linked.node.id) : undefined;

    for (const layer of rowsOf(index, sheet.id, 'layer')) {
      const tags = extractTags(layer.text);
      if (!tags.length) continue;

      const input = layerInput(layer, setup);
      const reason = notCounted(input, setup);
      const counted = reason === null;
      const pfdValue = asChance(input.pfd);
      const rrf = pfdValue !== null && pfdValue > 0 ? Number((1 / pfdValue).toPrecision(4)) : null;

      for (const tag of tags) {
        const acc = ensure(tag);
        if (linkedNode) acc.nodes.set(linkedNode.nodeId, linkedNode);
        if (!acc.lopaLayerIds.has(layer.id)) {
          acc.lopaLayerIds.add(layer.id);
          acc.lopaLayers.push({
            sheetId: sheet.id,
            sheetNumber,
            sheetTitle,
            layerId: layer.id,
            layerName: layer.text.trim(),
            pfd: input.pfd.trim(),
            pfdValue,
            rrf,
            counted,
            reason,
          });
        }
      }
    }
  });

  // Map warnings to each tag
  const warningsByTag = new Map<string, TagIndependenceWarning[]>();
  for (const w of allWarnings) {
    for (const t of w.tags) {
      const list = warningsByTag.get(t) ?? [];
      if (!list.some((existing) => existing.id === w.id)) {
        list.push(w);
      }
      warningsByTag.set(t, list);
    }
  }

  // Assemble & sort SCE entries
  const register: SceEntry[] = [...map.entries()].map(([tag, acc]) => {
    const countedLayers = acc.lopaLayers.filter((l) => l.counted && l.pfdValue !== null);
    const lowestPfd = countedLayers.length
      ? Math.min(...countedLayers.map((l) => l.pfdValue!))
      : null;
    const maxRrf = lowestPfd !== null && lowestPfd > 0 ? Number((1 / lowestPfd).toPrecision(4)) : null;
    const silBand = maxRrf !== null ? silFor(maxRrf) : null;
    const warnings = warningsByTag.get(tag) ?? [];
    const nodes = [...acc.nodes.values()].sort((a, b) => a.nodeNumber - b.nodeNumber);

    return {
      tag,
      parsed: acc.parsed,
      category: acc.parsed.category,
      loopFamily: acc.parsed.family,
      nodes,
      causes: acc.causes,
      lopaLayers: acc.lopaLayers,
      safeguardCount: acc.safeguardCount,
      lopaIplCount: countedLayers.length,
      totalLopaCount: acc.lopaLayers.length,
      lowestPfd,
      maxRrf,
      silBand,
      warnings,
      warningCount: warnings.length,
      inPid: pidTagSet.has(tag),
      performanceStandard: suggestedPerformanceStandard(acc.parsed.category, maxRrf),
    };
  });

  // Default sort: highest RRF (most safety-critical) first, then warnings, then LOPA IPL count, then tag
  register.sort(
    (a, b) =>
      (b.maxRrf ?? 0) - (a.maxRrf ?? 0) ||
      b.warningCount - a.warningCount ||
      b.lopaIplCount - a.lopaIplCount ||
      b.safeguardCount - a.safeguardCount ||
      a.tag.localeCompare(b.tag),
  );

  return register;
}

// ---- CSV Export ----

function csvCell(raw: string | number | null | undefined): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const SCE_CSV_HEADERS = [
  'Tag',
  'Category',
  'ISA Loop Family',
  'In P&ID',
  'HAZOP Nodes',
  'Linked Causes',
  'Safeguard Credits',
  'Counted LOPA IPLs',
  'Lowest PFD',
  'Max RRF',
  'SIL Band',
  'Independence Warnings',
  'Warning Details',
  'Suggested Performance / Testing Standard',
] as const;

/** Export the SCE Register to RFC 4180 CSV text. */
export function exportSceCsv(register: SceEntry[]): string {
  const lines: string[] = [SCE_CSV_HEADERS.map(csvCell).join(',')];

  for (const row of register) {
    const nodesText = row.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join('; ');
    const causesText = row.causes.map((c) => `${c.ref} (${c.text})`).join('; ');
    const warningDetails = row.warnings.map((w) => `[${w.sheetTitle}] ${w.message}`).join(' | ');

    lines.push(
      [
        row.tag,
        row.category,
        row.loopFamily,
        row.inPid ? 'Yes' : 'No',
        nodesText,
        causesText,
        row.safeguardCount,
        row.lopaIplCount,
        row.lowestPfd !== null ? scientific(row.lowestPfd) : '',
        row.maxRrf !== null ? String(row.maxRrf) : '',
        row.silBand ?? '',
        row.warningCount,
        warningDetails,
        row.performanceStandard,
      ]
        .map(csvCell)
        .join(','),
    );
  }

  return lines.join('\r\n') + '\r\n';
}

// ---- XLSX Export (pure offline OOXML via fflate zipSync) ----

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ILLEGAL_XML_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

function cleanXmlText(raw: string): string {
  const s = raw.replace(/\r\n?/g, '\n').replace(ILLEGAL_XML_RE, '');
  return s.length > 32_767 ? s.slice(0, 32_767) : s;
}

function escapeXml(raw: string): string {
  return cleanXmlText(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

type XlsxCell =
  | { type: 's'; value: string; style: number }
  | { type: 'n'; value: number; style: number };

class XlsxStrings {
  private readonly items: string[] = [];
  private readonly map = new Map<string, number>();

  intern(raw: string): number {
    const cleaned = cleanXmlText(raw);
    const existing = this.map.get(cleaned);
    if (existing !== undefined) return existing;
    const id = this.items.length;
    this.items.push(cleaned);
    this.map.set(cleaned, id);
    return id;
  }

  toXml(): string {
    const si = this.items
      .map((text) => {
        const preserve = text.length > 0 && (/^\s|\s$|\n|\t/.test(text) || text.includes('  '));
        return `<si><t${preserve ? ' xml:space="preserve"' : ''}>${escapeXml(text)}</t></si>`;
      })
      .join('');
    return (
      `${XML_DECL}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
      `count="${this.items.length}" uniqueCount="${this.items.length}">${si}</sst>`
    );
  }
}

// Fixed style indices for SCE workbook
const STYLE_PLAIN = 0;
const STYLE_TITLE = 1;
const STYLE_HEADER = 2;
const STYLE_TEXT = 3;
const STYLE_ZEBRA = 4;
const STYLE_WARN = 5;
const STYLE_NUM = 6;
const STYLE_SCI = 7;

function buildStylesXml(): string {
  return (
    `${XML_DECL}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="1"><numFmt numFmtId="164" formatCode="0.00E+00"/></numFmts>` +
    `<fonts count="4">` +
    `<font><sz val="10"/><name val="Calibri"/><color rgb="FF18212D"/></font>` +
    `<font><b/><sz val="14"/><name val="Calibri"/><color rgb="FF0F6CBD"/></font>` +
    `<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>` +
    `<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF92400E"/></font>` +
    `</fonts>` +
    `<fills count="5">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF0F6CBD"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF6F8FB"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="2">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border>` +
    `<left style="thin"><color rgb="FFDDE4ED"/></left>` +
    `<right style="thin"><color rgb="FFDDE4ED"/></right>` +
    `<top style="thin"><color rgb="FFDDE4ED"/></top>` +
    `<bottom style="thin"><color rgb="FFDDE4ED"/></bottom>` +
    `<diagonal/>` +
    `</border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="8">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    `<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
    `<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" horizontal="right"/></xf>` +
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" horizontal="right"/></xf>` +
    `</cellXfs>` +
    `</styleSheet>`
  );
}

function buildSheetXml(
  rows: XlsxCell[][],
  colWidths: number[],
  strings: XlsxStrings,
  freezeRow: number,
  autoFilterRange?: string,
): string {
  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const rowsXml = rows
    .map((cells, rIdx) => {
      const rNum = rIdx + 1;
      const cellsXml = cells
        .map((cell, cIdx) => {
          const ref = `${colLetter(cIdx)}${rNum}`;
          if (cell.type === 'n') {
            return `<c r="${ref}" s="${cell.style}"><v>${cell.value}</v></c>`;
          }
          const idx = strings.intern(cell.value);
          return `<c r="${ref}" t="s" s="${cell.style}"><v>${idx}</v></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cellsXml}</row>`;
    })
    .join('');

  const sheetViews =
    freezeRow > 0
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${freezeRow}" topLeftCell="A${freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  const filterXml = autoFilterRange ? `<autoFilter ref="${autoFilterRange}"/>` : '';

  return (
    `${XML_DECL}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    sheetViews +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowsXml}</sheetData>` +
    filterXml +
    `</worksheet>`
  );
}

/**
 * Export the Safety-Critical Equipment (SCE) Register as an Excel 2007+ (.xlsx) workbook
 * using fflate `zipSync`. Includes two worksheets: "SCE Register" and "Independence Warnings".
 */
export function exportSceXlsx(register: SceEntry[], studyTitle: string): Uint8Array {
  const title = studyTitle.trim() || 'Hazwright Study';
  const strings = new XlsxStrings();

  // Sheet 1: SCE Register
  const sceRows: XlsxCell[][] = [
    [{ type: 's', value: `${title} — Safety-Critical Equipment (SCE) Register`, style: STYLE_TITLE }],
    [
      {
        type: 's',
        value: `Total SCE Tags: ${register.length} | Credited in LOPA: ${register.filter((r) => r.lopaIplCount > 0).length} | With Independence Warnings: ${register.filter((r) => r.warningCount > 0).length}`,
        style: STYLE_PLAIN,
      },
    ],
    SCE_CSV_HEADERS.map((h) => ({ type: 's' as const, value: h, style: STYLE_HEADER })),
  ];

  register.forEach((row, idx) => {
    const baseStyle = row.warningCount > 0 ? STYLE_WARN : idx % 2 === 1 ? STYLE_ZEBRA : STYLE_TEXT;
    const nodesText = row.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join('\n');
    const causesText = row.causes.map((c) => `${c.ref}: ${c.text}`).join('\n');
    const warningDetails = row.warnings.map((w) => `[${w.sheetTitle}] ${w.message}`).join('\n');

    sceRows.push([
      { type: 's', value: row.tag, style: baseStyle },
      { type: 's', value: row.category, style: baseStyle },
      { type: 's', value: row.loopFamily, style: baseStyle },
      { type: 's', value: row.inPid ? 'Yes' : 'No', style: baseStyle },
      { type: 's', value: nodesText, style: baseStyle },
      { type: 's', value: causesText, style: baseStyle },
      { type: 'n', value: row.safeguardCount, style: STYLE_NUM },
      { type: 'n', value: row.lopaIplCount, style: STYLE_NUM },
      row.lowestPfd !== null
        ? { type: 'n', value: row.lowestPfd, style: STYLE_SCI }
        : { type: 's', value: '', style: baseStyle },
      row.maxRrf !== null
        ? { type: 'n', value: row.maxRrf, style: STYLE_NUM }
        : { type: 's', value: '', style: baseStyle },
      { type: 's', value: row.silBand ?? '', style: baseStyle },
      { type: 'n', value: row.warningCount, style: row.warningCount > 0 ? STYLE_WARN : STYLE_NUM },
      { type: 's', value: warningDetails, style: baseStyle },
      { type: 's', value: row.performanceStandard, style: baseStyle },
    ]);
  });

  const sceWidths = [14, 22, 14, 10, 26, 36, 14, 14, 14, 12, 14, 14, 42, 48];
  const lastSceRow = Math.max(3, sceRows.length);
  const sheet1Xml = buildSheetXml(
    sceRows,
    sceWidths,
    strings,
    3,
    `A3:${colLetter(SCE_CSV_HEADERS.length - 1)}${lastSceRow}`,
  );

  // Sheet 2: Independence Warnings (deduplicated across tags)
  const uniqueWarnings = new Map<string, TagIndependenceWarning>();
  for (const row of register) {
    for (const w of row.warnings) {
      uniqueWarnings.set(w.id, w);
    }
  }
  const warnList = [...uniqueWarnings.values()];
  const warnHeaders = ['LOPA Sheet', 'Type', 'Severity', 'Tag / Loop Family', 'Tags Involved', 'Message'];
  const warnRows: XlsxCell[][] = [
    [{ type: 's', value: `${title} — IPL Independence Warnings`, style: STYLE_TITLE }],
    warnHeaders.map((h) => ({ type: 's' as const, value: h, style: STYLE_HEADER })),
  ];
  if (warnList.length === 0) {
    warnRows.push([{ type: 's', value: 'No tag or ISA loop independence warnings detected.', style: STYLE_PLAIN }]);
  } else {
    warnList.forEach((w) => {
      warnRows.push([
        { type: 's', value: w.sheetTitle, style: STYLE_WARN },
        { type: 's', value: w.kind, style: STYLE_WARN },
        { type: 's', value: w.severity.toUpperCase(), style: STYLE_WARN },
        { type: 's', value: w.tagOrFamily, style: STYLE_WARN },
        { type: 's', value: w.tags.join(', '), style: STYLE_WARN },
        { type: 's', value: w.message, style: STYLE_WARN },
      ]);
    });
  }
  const sheet2Xml = buildSheetXml(
    warnRows,
    [28, 24, 12, 18, 24, 64],
    strings,
    2,
    `A2:F${Math.max(2, warnRows.length)}`,
  );

  const now = new Date().toISOString();
  const contentTypes =
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    `</Types>`;

  const rootRels =
    `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
    `</Relationships>`;

  const workbookXml =
    `${XML_DECL}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<bookViews><workbookView activeTab="0"/></bookViews>` +
    `<sheets>` +
    `<sheet name="SCE Register" sheetId="1" r:id="rId1"/>` +
    `<sheet name="Independence Warnings" sheetId="2" r:id="rId2"/>` +
    `</sheets></workbook>`;

  const workbookRels =
    `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `</Relationships>`;

  const coreXml =
    `${XML_DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    `xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${escapeXml(`${title} - SCE Register`)}</dc:title>` +
    `<dc:creator>Hazwright</dc:creator>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>` +
    `</cp:coreProperties>`;

  const appXml =
    `${XML_DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ` +
    `xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
    `<Application>Hazwright</Application>` +
    `<HeadingPairs><vt:vector size="2" baseType="variant">` +
    `<vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant>` +
    `<vt:variant><vt:i4>2</vt:i4></vt:variant>` +
    `</vt:vector></HeadingPairs>` +
    `<TitlesOfParts><vt:vector size="2" baseType="lpstr">` +
    `<vt:lpstr>SCE Register</vt:lpstr>` +
    `<vt:lpstr>Independence Warnings</vt:lpstr>` +
    `</vt:vector></TitlesOfParts>` +
    `</Properties>`;

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rootRels),
    'docProps/core.xml': strToU8(coreXml),
    'docProps/app.xml': strToU8(appXml),
    'xl/workbook.xml': strToU8(workbookXml),
    'xl/_rels/workbook.xml.rels': strToU8(workbookRels),
    'xl/styles.xml': strToU8(buildStylesXml()),
    'xl/worksheets/sheet1.xml': strToU8(sheet1Xml),
    'xl/worksheets/sheet2.xml': strToU8(sheet2Xml),
    'xl/sharedStrings.xml': strToU8(strings.toXml()),
  };

  return zipSync(files, { level: 6 });
}

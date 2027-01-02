// A bowtie made from a HAZOP row or a LOPA sheet: what the row gives it, the first guesses for
// its top event and hazard, and bringing it up to date when the row changes afterwards.
import { newId } from '../study/columns';
import { ownText, setupOf as hazopSetupOf } from '../study/hazop';
import { causeOf, KEY, layerInput, notCounted, rowsOf, setupOf as lopaSetupOf } from '../study/lopa';
import { linkedItems, type Entries, type Entry, type Index } from '../study/model';
import { levelLabel, matrixOf, ratingOf, type Matrix } from '../study/risk';
import { causeWording, locate } from '../study/study-walk';
import {
  createBlankBarrier, createBlankConsequence, createBlankThreat, inferBarrierType,
  type BowtieBarrier, type BowtieDiagram, type BowtieRow, type BowtieRowBarrier, type BowtieSource,
} from './bowtie';

/** The row to draw: a consequence of the HAZOP worksheet, or a LOPA sheet. */
export type BowtieFrom = { kind: 'scenario' | 'lopa'; id: string };

function stageRate(m: Matrix, c: Entry): { severity?: string; riskColor?: string } {
  let severity: string | undefined;
  for (let i = m.stages.length - 1; i >= 0; i--) {
    const r = ratingOf(m, c, m.stages[i].id);
    if (r.worst) return { severity: levelLabel(r.worst.severity), riskColor: r.worst.risk.color };
    const f = Object.values(r.severities)[0];
    if (f && !severity) severity = levelLabel(f);
  }
  return { severity };
}

function scenarioRow(entries: Entries, index: Index, id: string): BowtieRow | null {
  const sc = entries.get(id);
  if (sc?.kind !== 'scenario') return null;
  const { severity, riskColor } = stageRate(matrixOf(entries), sc);
  return {
    threat: { title: causeWording(entries, sc).trim() || 'Initiating cause' },
    consequence: { title: sc.detail.trim() || 'Consequence', ...(severity ? { severity } : {}), ...(riskColor ? { riskColor } : {}) },
    barriers: linkedItems(entries, index, sc.id, 'safeguard').map(({ link, item }) => ({ key: link.id, title: item.text || 'Safeguard', linkedSafeguardId: item.id })),
  };
}

function lopaRow(entries: Entries, index: Index, id: string): BowtieRow | null {
  const sh = entries.get(id);
  if (sh?.kind !== 'lopa') return null;
  const from = causeOf(entries, sh), setup = lopaSetupOf(entries), m = matrixOf(entries);
  const barriers = rowsOf(index, sh.id, 'layer').map((l): BowtieRowBarrier => {
    const inp = layerInput(l, setup), pfd = inp.pfd.trim(), sg = l.values[KEY.from] || undefined;
    return { key: l.id, title: l.text.trim() || 'Protection layer', effectiveness: notCounted(inp, setup) === null ? 'effective' : !pfd ? 'unassessed' : 'degraded', ...(pfd ? { pfd } : {}), ...(sg ? { linkedSafeguardId: sg } : {}) };
  });
  const sid = sh.values[KEY.severity] ?? '', sl = m.severities.find((s) => s.id === sid);
  const severity = sl ? levelLabel(sl) : sid.trim() || undefined;
  let riskColor = from?.cause ? stageRate(m, from.cause).riskColor : undefined;
  if (!riskColor && sl && m.risks.length) {
    const col = m.severities.indexOf(sl);
    let best = -1;
    for (const row of m.cells) { const idx = m.risks.findIndex((r) => r.id === row?.[col]); if (idx > best) best = idx; }
    if (best >= 0) riskColor = m.risks[best].color;
  }
  const frequency = sh.values[KEY.frequency]?.trim() || undefined;
  return {
    threat: { title: sh.values[KEY.event]?.trim() || from?.text.trim() || 'Initiating event', ...(frequency ? { frequency } : {}) },
    consequence: { title: sh.detail.trim() || from?.consequence.trim() || sh.text.trim() || 'Consequence', ...(severity ? { severity } : {}), ...(riskColor ? { riskColor } : {}) },
    barriers,
  };
}

const readRow = (entries: Entries, index: Index, from: BowtieFrom) => (from.kind === 'lopa' ? lopaRow : scenarioRow)(entries, index, from.id);

/** The row a diagram was made from, as it reads now. Null when it has none, or it was deleted. */
export function rowOf(entries: Entries, index: Index, d: BowtieDiagram): BowtieRow | null {
  return d.linkedLopaId ? lopaRow(entries, index, d.linkedLopaId) : d.linkedScenarioId ? scenarioRow(entries, index, d.linkedScenarioId) : null;
}

// ---- starting a diagram ----

const LOSS_EVENTS: [RegExp, string][] = [
  [/\bloss of (primary )?containment\b|\bLOPC\b/i, 'Loss of containment'],
  [/\bloss of control\b/i, 'Loss of control'],
  [/\b(runaway|uncontrolled) reaction\b|\breaction runaway\b/i, 'Runaway reaction'],
  [/\b(leak(s|age|ing)?|spill(s|age)?|ruptur(e|es|ed|ing)|overflow(s|ing)?|(release|escape) (of|to))\b/i, 'Loss of containment'],
  [/\bover-?pressur(e|es|ed|i[sz]ation|i[sz]ed|i[sz]es|ing)\b/i, 'Overpressure'],
];
const DENIED = /\b(no|not|without|never|prevent(s|ed|ing)?|avoid(s|ed|ing)?)\s+(\w+\s+){0,2}$/i;

/** The moment control is lost, when the consequence names one. Otherwise blank: the deviation is not it. */
export function lossEventIn(text: string): string {
  for (const [words, name] of LOSS_EVENTS) {
    const at = text.search(words);
    if (at >= 0 && !DENIED.test(text.slice(0, at))) return name;
  }
  return '';
}

const MATERIAL_FIELD = /\b(materials?|fluids?|substances?|chemicals?|contents|inventory)\b/i;
const NOT_PROCESS = /\b(construction|piping|pipe|vessel|balance)\b/i;

function materialOf(entries: Entries, node: Entry | undefined): string {
  if (!node) return '';
  const fields = hazopSetupOf(entries).nodeFields.filter((f) => MATERIAL_FIELD.test(f.name) && !NOT_PROCESS.test(f.name));
  for (const f of fields) { const t = ownText(f, node).trim().replace(/\s+/g, ' '); if (t) return t; }
  return '';
}

/** What to offer in the New bowtie box, and the row's words to choose by. */
export function bowtieStart(entries: Entries, index: Index, from: BowtieFrom): { topEvent: string; hazard: string; cause: string; consequence: string } | null {
  const at = entries.get(from.id);
  const row = readRow(entries, index, from);
  if (!at || !row) return null;
  const node = from.kind === 'lopa' ? causeOf(entries, at)?.node : locate(entries, at.id)?.node;
  return {
    topEvent: lossEventIn(row.consequence.title) || (from.kind === 'lopa' ? lossEventIn(at.text) : ''),
    hazard: materialOf(entries, node), cause: row.threat.title, consequence: row.consequence.title,
  };
}

const newBarrier = (b: BowtieRowBarrier): BowtieBarrier =>
  createBlankBarrier({ title: b.title, barrierType: inferBarrierType(b.title), effectiveness: b.effectiveness, pfd: b.pfd, linkedSafeguardId: b.linkedSafeguardId });

/** A diagram of the row, with the top event and hazard the user gave. Either may be blank. */
export function bowtieFromRow(entries: Entries, index: Index, from: BowtieFrom, named: { topEvent: string; hazard: string }): BowtieDiagram | null {
  const at = entries.get(from.id);
  const row = readRow(entries, index, from);
  if (!at || !row) return null;
  const isLopa = from.kind === 'lopa', origin = isLopa ? causeOf(entries, at) : null, place = isLopa ? origin : locate(entries, at.id);
  const node = place?.node, dev = place?.deviation;
  const nt = node?.text.trim() || (isLopa && at.text.trim()) || 'Process Hazard', dt = dev?.text.trim() || (isLopa && at.text.trim()) || 'Loss of Control';
  const scenarioId = isLopa ? origin?.cause.id : at.id;
  const barriers = row.barriers.map(newBarrier);
  const threat = createBlankThreat({ ...row.threat, barriers }), consequence = createBlankConsequence(row.consequence);
  return {
    id: newId(), name: (isLopa && at.text.trim()) || (node?.text.trim() ? `${nt} — ${dt}` : dt),
    hazard: { title: named.hazard.trim(), description: node?.detail.trim() ?? '' },
    topEvent: { title: named.topEvent.trim(), description: (isLopa && at.detail.trim()) || dev?.detail.trim() || '' },
    ...(node ? { linkedNodeId: node.id } : {}), ...(scenarioId ? { linkedScenarioId: scenarioId } : {}), ...(isLopa ? { linkedLopaId: at.id } : {}),
    source: { ...row, threatId: threat.id, consequenceId: consequence.id, barrierIds: Object.fromEntries(row.barriers.map((b, i) => [b.key, barriers[i]!.id])) },
    threats: [threat], consequences: [consequence],
  };
}

// ---- when the row has changed ----

const tidy = (t: string | undefined) => (t ?? '').trim().replace(/\s+/g, ' ');
const same = (a: string | undefined, b: string | undefined) => tidy(a) === tidy(b);
/** The user's own wording stays; words still as the row gave them follow the row. */
const follow = <T extends string | undefined>(mine: T, was: T, now: T): T => (same(mine, was) ? now : mine);

/** Everything a row says, as one string. The order of its barriers is the diagram's own. */
const print = (r: BowtieRow) => JSON.stringify([
  ...[r.threat.title, r.threat.frequency, r.consequence.title, r.consequence.severity, r.consequence.riskColor].map(tidy),
  r.barriers.map((b) => [b.key, tidy(b.title), b.effectiveness ?? '', tidy(b.pfd)]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
]);

/**
 * A diagram from before rows were remembered says only which row it came from. Its first threat
 * and consequence, and the barriers that point at a safeguard, are taken as the row's own.
 */
function assumedSource(d: BowtieDiagram, row: BowtieRow): BowtieSource {
  const t = d.threats.find((x) => same(x.title, row.threat.title)) ?? d.threats[0];
  const c = d.consequences.find((x) => same(x.title, row.consequence.title)) ?? d.consequences[0];
  const left = [...(t?.barriers ?? [])], barriers: BowtieRowBarrier[] = [], barrierIds: Record<string, string> = {};
  const claim = (key: string, b: BowtieBarrier, now?: BowtieRowBarrier) => {
    left.splice(left.indexOf(b), 1);
    barrierIds[key] = b.id;
    // Only what the row speaks about can be the row's. A PFD it does not give was typed by the user.
    barriers.push({ key, title: b.title, ...(!now || now.effectiveness ? { effectiveness: b.effectiveness } : {}), ...(!now || now.pfd !== undefined ? { pfd: b.pfd } : {}) });
  };
  for (const by of [
    (b: BowtieBarrier, r: BowtieRowBarrier) => Boolean(r.linkedSafeguardId) && b.linkedSafeguardId === r.linkedSafeguardId,
    (b: BowtieBarrier, r: BowtieRowBarrier) => same(b.title, r.title),
  ]) for (const r of row.barriers) {
    const b = r.key in barrierIds ? undefined : left.find((x) => by(x, r));
    if (b) claim(r.key, b, r);
  }
  for (const b of left.filter((x) => x.linkedSafeguardId)) claim(`gone:${b.id}`, b);
  return {
    threat: { title: t?.title ?? '', ...(row.threat.frequency !== undefined ? { frequency: t?.frequency } : {}) },
    consequence: { title: c?.title ?? '', ...(row.consequence.severity !== undefined ? { severity: c?.severity } : {}), ...(row.consequence.riskColor !== undefined ? { riskColor: c?.riskColor } : {}) },
    barriers, threatId: t?.id ?? '', consequenceId: c?.id ?? '', barrierIds,
  };
}

/** 'unsure': an older diagram that reads differently from its row, and which of the two was reworded is not known. */
export function rowState(d: BowtieDiagram, row: BowtieRow | null): 'same' | 'changed' | 'unsure' {
  if (!row) return 'same';
  if (d.source) { const now = print(row); return now === print(d.source) || now === d.source.kept ? 'same' : 'changed'; }
  const was = assumedSource(d, row), old = new Map(was.barriers.map((b) => [b.key, b.title]));
  const alike = same(was.threat.title, row.threat.title) && same(was.consequence.title, row.consequence.title)
    && old.size === row.barriers.length && row.barriers.every((b) => old.has(b.key) && same(old.get(b.key), b.title));
  return alike ? 'same' : 'unsure';
}

/** The diagram brought up to date with its row. What the user added, reworded or removed stays so. */
export function updateFromRow(d: BowtieDiagram, row: BowtieRow): BowtieDiagram {
  const src = d.source ?? assumedSource(d, row);
  const wasOf = new Map(src.barriers.map((b) => [src.barrierIds[b.key], b])), nowOf = new Map(row.barriers.map((b) => [b.key, b]));
  const added = row.barriers.filter((b) => !src.barriers.some((x) => x.key === b.key)).map((b) => ({ key: b.key, barrier: newBarrier(b) }));

  const refresh = (b: BowtieBarrier): BowtieBarrier[] => {
    const was = wasOf.get(b.id);
    if (!was) return [b];
    const now = nowOf.get(was.key), typeWas = inferBarrierType(was.title), unassessed = 'unassessed' as const;
    if (!now) {
      const untouched = same(b.title, was.title) && b.barrierType === typeWas && b.effectiveness === (was.effectiveness ?? unassessed)
        && same(b.pfd, was.pfd) && !b.owner.trim() && !b.degradationFactors.length;
      return untouched ? [] : [b];
    }
    const title = follow(b.title, was.title, now.title), pfd = follow(b.pfd, was.pfd, now.pfd);
    const { pfd: _pfd, linkedSafeguardId: _link, ...rest } = b;
    return [{
      ...rest, title, barrierType: b.barrierType === typeWas ? inferBarrierType(title) : b.barrierType,
      effectiveness: follow(b.effectiveness, was.effectiveness ?? unassessed, now.effectiveness ?? unassessed),
      ...(pfd !== undefined ? { pfd } : {}), ...(now.linkedSafeguardId ? { linkedSafeguardId: now.linkedSafeguardId } : {}),
    }];
  };

  const { kept: _kept, ...base } = src;
  return {
    ...d,
    source: { ...base, ...row, barrierIds: Object.fromEntries(row.barriers.map((b) => [b.key, src.barrierIds[b.key] ?? added.find((a) => a.key === b.key)?.barrier.id ?? ''])) },
    threats: d.threats.map((t) => {
      const barriers = t.barriers.flatMap(refresh);
      if (t.id !== src.threatId) return { ...t, barriers };
      const frequency = follow(t.frequency, src.threat.frequency, row.threat.frequency);
      return { ...t, title: follow(t.title, src.threat.title, row.threat.title), frequency, barriers: [...barriers, ...added.map((a) => a.barrier)] };
    }),
    consequences: d.consequences.map((c) => c.id !== src.consequenceId ? c : {
      ...c, title: follow(c.title, src.consequence.title, row.consequence.title),
      severity: follow(c.severity, src.consequence.severity, row.consequence.severity), riskColor: follow(c.riskColor, src.consequence.riskColor, row.consequence.riskColor),
    }),
  };
}

/** The user wants the diagram as it is: do not ask again until the row changes once more. */
export function keepAsDrawn(d: BowtieDiagram, row: BowtieRow): BowtieDiagram {
  if (d.source) return { ...d, source: { ...d.source, kept: print(row) } };
  const { threatId, consequenceId, barrierIds } = assumedSource(d, row);
  return { ...d, source: { ...row, threatId, consequenceId, barrierIds } };
}

// Every equipment tag in the study: the list the worksheet suggests from, and the register of
// safety critical equipment. It reads the drawings too, when the study has any.
import { csvCell } from '../study/csv';
import { asChance, causeOf, excelNumberFormat, formatNumber, layerInput, notCounted, setupOf as lopaOf, silFor, type Looks } from '../study/lopa';
import { linkedItems, type Entries, type Entry, type Index } from '../study/model';
import { buildXlsx, escXml, XML_DECL, type XlsxCell } from '../study/ooxml';
import { PID_ID, pidStudioOf, type PidStudioData } from '../pid/pid-studio';
import { detailsOf, sceTagKey } from '../study/report';
import { locate, walkScenarios } from '../study/study-walk';
import {
  auditTagIndependence, bag, formatIndependenceJustification, lopaSheets, parseTagLoop, slotOf,
  unresolvedIndependenceWarnings, type ParsedTag, type TagCatalogEntry, type TagCategory, type TagIndependenceWarning, type TagSourceKind,
} from '../study/tags';

const pidSlots = new WeakMap<object, string[]>();
const pidRecCache = new WeakMap<object, PidStudioData>();

const pidTags = (o: object, a?: string, b?: string) => { let h = pidSlots.get(o); if (!h) pidSlots.set(o, (h = bag(a, b))); return h; };
function getPid(entries: Entries, st?: PidStudioData): PidStudioData {
  if (st) return st;
  const r = entries.get(PID_ID);
  if (!r) return pidStudioOf(entries);
  let h = pidRecCache.get(r);
  if (!h) pidRecCache.set(r, (h = pidStudioOf(entries)));
  return h;
}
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

/** The register without the tags the team leaves out, unless `all` asks for those too. */
export function buildSceRegister(entries: Entries, index: Index, pidState?: PidStudioData, all = false): SceEntry[] {
  const choices = detailsOf(entries);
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

  return [...map.entries()].filter(([tag]) => all || choices[sceTagKey(tag)] !== 'out').map(([tag, a]) => {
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

export const SCE_CSV_HEADERS = ['Tag', 'Category', 'ISA Loop Family', 'In P&ID', 'HAZOP Nodes', 'Linked Causes', 'Safeguard Credits', 'Counted LOPA IPLs', 'Lowest PFD', 'Max RRF', 'SIL Band', 'Independence Warnings', 'Warning Details', 'Suggested Performance / Testing Standard'] as const;

const fmtSceWarn = (w: TagIndependenceWarning) =>
  `[${w.sheetTitle}] ${w.resolved ? `Justified (${formatIndependenceJustification(w)}): ` : ''}${w.message}`;

export const exportSceCsv = (reg: SceEntry[], looks: Looks): string => `${[
  SCE_CSV_HEADERS.map(csvCell).join(','),
  ...reg.map((r) => [
    r.tag, r.category, r.loopFamily, r.inPid ? 'Yes' : 'No',
    r.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join('; '), r.causes.map((c) => `${c.ref} (${c.text})`).join('; '),
    r.safeguardCount, r.lopaIplCount, r.lowestPfd !== null ? formatNumber(r.lowestPfd, looks) : '', r.maxRrf !== null ? String(r.maxRrf) : '',
    r.silBand ?? '', r.warningCount, r.warnings.map(fmtSceWarn).join(' | '), r.performanceStandard,
  ].map(csvCell).join(',')),
].join('\r\n')}\r\n`;

const xf = (nf: number, f: number, fl: number, b: number, al?: string) =>
  `<xf numFmtId="${nf}" fontId="${f}" fillId="${fl}" borderId="${b}" xfId="0"${nf ? ' applyNumberFormat="1"' : ''}${f ? ' applyFont="1"' : ''}${fl ? ' applyFill="1"' : ''}${b ? ' applyBorder="1"' : ''}${al ? ` applyAlignment="1"><alignment ${al}/></xf>` : '/>'}`;
const sceStyles = (looks: Looks) => `${XML_DECL}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="${escXml(excelNumberFormat(looks))}"/></numFmts><fonts count="4">${[['10', 'FF18212D', ''], ['14', 'FF0F6CBD', '<b/>'], ['10', 'FFFFFFFF', '<b/>'], ['10', 'FF92400E', '<b/>']].map(([sz, c, b]) => `<font>${b}<sz val="${sz}"/><name val="Calibri"/><color rgb="${c}"/></font>`).join('')}</fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${['FF0F6CBD', 'FFF6F8FB', 'FFFEF3C7'].map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/></patternFill></fill>`).join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map((s) => `<${s} style="thin"><color rgb="FFDDE4ED"/></${s}>`).join('')}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">${[xf(0, 0, 0, 0), xf(0, 1, 0, 0), xf(0, 2, 2, 1, 'vertical="center" wrapText="1"'), xf(0, 0, 0, 1, 'vertical="top" wrapText="1"'), xf(0, 0, 3, 1, 'vertical="top" wrapText="1"'), xf(0, 3, 4, 1, 'vertical="top" wrapText="1"'), xf(1, 0, 0, 1, 'vertical="top" horizontal="right"'), xf(164, 0, 0, 1, 'vertical="top" horizontal="right"')].join('')}</cellXfs></styleSheet>`;

export function exportSceXlsx(register: SceEntry[], studyTitle: string, looks: Looks): Uint8Array {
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
  ], sceStyles(looks), `${title} - SCE Register`);
}

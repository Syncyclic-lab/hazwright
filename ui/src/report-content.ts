// Turns a study into ordered report blocks (headings, paragraphs, tables) shared by PDF and DOCX.
import { shares, type Column } from './columns';
import { layout, ownText, setupOf as hazopOf, stageOf } from './hazop';
import { asChance, causeOf, formatNumber, KEY, layerInput, notCounted, rowsOf, scientific, setupOf as lopaOf, shortAnswer, silFor, sumOf, summarize, times } from './lopa';
import { buildIndex, linkedItems, type Entries, type Entry, type Index, type ItemKind } from './model';
import { detailsOf, fill, nodeKey, reportOf, wordsFor, type ReportSetup, type Section } from './report';
import { attachmentsOf, formatAttachmentsForReport, revalidationOf } from './revalidation';
import { chipText, matrixOf, rankAt, ratingOf, textOn, type Level, type Matrix, type RiskLevel } from './risk';
import { buildAttendanceMatrix, PARKING_LOT_CATEGORY_LABELS, sessionsOf } from './session-log';
import { buildSceRegister } from './tags';

export type Run = { text: string; bold?: boolean; muted?: boolean; color?: string };
export type Cell = { runs: Run[]; fill?: string };
export type Row = { cells: Cell[]; band?: boolean };
export type Block =
  | { type: 'cover'; kicker: string; title: string; subtitle: string; facts: [string, string][]; text: string }
  | { type: 'contents'; title: string }
  | { type: 'heading'; text: string; level: 1 | 2 }
  | { type: 'text'; text: string; muted?: boolean; bold?: boolean }
  | { type: 'table'; widths: number[]; head?: string[]; rows: Row[] }
  | { type: 'page' };

type Study = {
  entries: Entries; index: Index; report: ReportSetup; matrix: Matrix; words: Record<string, string>;
  nodes: { node: Entry; number: number }[]; refs: Map<string, string>;
  items: Map<string, { ref: string; item: Entry; causes: string[] }>;
  sheets: ReturnType<typeof summarize>;
};

const cell = (text: string, more: Omit<Run, 'text'> = {}): Cell => ({ runs: text ? [{ text, ...more }] : [] });
const filled = (color: string, text: string, bold = false): Cell => ({ fill: color, runs: [{ text, color: textOn(color), bold }] });
const pill = (bg: string, ink: string, text: string): Cell => ({ fill: bg, runs: [{ text, color: ink, bold: true }] });
const tbl = (widths: number[], head: string[] | undefined, rows: Row[]): Block => ({ type: 'table', widths, ...(head ? { head } : {}), rows });
const txt = (text: string, o: { muted?: boolean; bold?: boolean } = {}): Block => ({ type: 'text', text, ...o });
const hdg = (level: 1 | 2, text: string): Block => ({ type: 'heading', level, text });

export function read(entries: Entries, studyTitle: string, today: string): Study {
  const index = buildIndex(entries), report = reportOf(entries), details = detailsOf(entries);
  const nodes = index.nodes.map((node, i) => ({ node, number: i + 1 })).filter(({ node }) => details[nodeKey(node.id)] !== 'out');
  const refs = new Map<string, string>(), items: Study['items'] = new Map();
  let sg = 0, rec = 0;
  for (const { node, number } of nodes) {
    const devs = index.childrenOf(node.id);
    for (let d = 0; d < devs.length; d++) {
      const causes = index.childrenOf(devs[d]!.id);
      for (let c = 0; c < causes.length; c++) {
        const cause = causes[c]!;
        refs.set(cause.id, `${number}.${d + 1}.${c + 1}`);
        for (const kind of ['safeguard', 'recommendation'] as ItemKind[]) {
          for (const { item } of linkedItems(entries, index, cause.id, kind)) {
            const k = items.get(item.id);
            if (k) k.causes.push(cause.id);
            else items.set(item.id, { ref: kind === 'safeguard' ? `S${++sg}` : `R${++rec}`, item, causes: [cause.id] });
          }
        }
      }
    }
  }
  return { entries, index, report, matrix: matrixOf(entries), words: wordsFor(details, studyTitle, today), nodes, refs, items, sheets: summarize(entries, index) };
}

function cover({ words }: Study, section: Section): Block {
  const facts: [string, string][] = [['Client', words.client!], ['Site or unit', words.site!], ['Project number', words.project!], ['Revision', words.revision!], ['Date', words.date!], ['Facilitator', words.facilitator!], ['Scribe', words.scribe!], ['Team', words.team!]];
  return { type: 'cover', kicker: fill(section.title, words), title: words.title!, subtitle: words.subtitle!, facts: facts.filter(([, v]) => v), text: fill(section.text, words) };
}

function matrixBlocks({ matrix }: Study): Block[] {
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse(), across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const rows: Row[] = down.map((r) => ({ cells: [cell(`${r.code}  ${r.name}`, { bold: true }), ...across.map((c) => { const rk = matrix.severityOnRows ? rankAt(matrix, c.id, r.id) : rankAt(matrix, r.id, c.id); return rk ? filled(rk.color, rk.name) : cell(''); })] }));
  const sh = 1 / (across.length + 1.4);
  const scale = (levels: Level[], extra: (l: Level) => string, head: string): Block => {
    const meant = levels.some((l) => extra(l));
    return tbl(meant ? [0.08, 0.2, 0.72] : [0.08, 0.2], ['Code', head, ...(meant ? ['What it means'] : [])], levels.map((l) => ({ cells: [cell(l.code, { bold: true }), cell(l.name), ...(meant ? [cell(extra(l))] : [])] })));
  };
  return [
    tbl([sh * 1.4, ...across.map(() => sh)], [matrix.severityOnRows ? 'Severity / Frequency' : 'Frequency / Severity', ...across.map((l) => `${l.code}  ${l.name}`)], rows),
    tbl([0.2, 0.8], ['Risk rank', 'What is required'], [...matrix.risks].reverse().map((r) => ({ cells: [filled(r.color, r.name, true), cell(r.action)] }))),
    scale(matrix.severities, (l) => [l.description, ...matrix.categories.map((c) => (l.byCategory[c.id] ? `${c.name}: ${l.byCategory[c.id]}` : ''))].filter(Boolean).join('\n'), 'Severity'),
    scale(matrix.likelihoods, (l) => [l.description, l.perYear === null ? '' : `About ${l.perYear < 0.01 ? scientific(l.perYear) : formatNumber(l.perYear)} per year`].filter(Boolean).join('\n'), 'Frequency'),
  ];
}

function summaryBlocks({ entries, index, matrix, nodes, refs, items, sheets }: Study): Block[] {
  let devs = 0, sg = 0, rec = 0;
  for (const { node } of nodes) devs += index.childrenOf(node.id).length;
  for (const i of items.values()) if (i.ref.startsWith('S')) sg++; else if (i.ref.startsWith('R')) rec++;
  const causes = [...refs.keys()].map((id) => entries.get(id)!).filter(Boolean);
  const facts: [string, number | string][] = [['Nodes', nodes.length], ['Deviations', devs], ['Causes', causes.length], ['Safeguards', sg], ['Recommendations', rec], ['LOPA sheets', sheets.length]];
  if (sheets.length) facts.push(['LOPA sheets that meet their target', `${sheets.filter((s) => s.verdict.state === 'met').length} of ${sheets.length}`]);
  const stCounts = matrix.stages.map((st) => {
    const m = new Map<string, number>(); let un = 0;
    for (const c of causes) { const id = ratingOf(matrix, c, st.id).worst?.risk.id; if (id) m.set(id, (m.get(id) ?? 0) + 1); else un++; }
    return { m, un };
  });
  return [
    tbl([0.3, 0.12], ['In this study', 'Number'], facts.map(([n, v]) => ({ cells: [cell(n), cell(String(v))] }))),
    tbl([0.3, ...matrix.stages.map(() => 0.16)], ['Causes by risk rank', ...matrix.stages.map((s) => s.name)], [
      ...[...matrix.risks].reverse().map((r) => ({ cells: [filled(r.color, r.name, true), ...stCounts.map(({ m }) => cell(String(m.get(r.id) ?? 0)))] })),
      { cells: [cell('Not rated'), ...stCounts.map(({ un }) => cell(String(un)))] },
    ]),
  ];
}

function ratingCell({ matrix }: Study, cause: Entry, stage: string): Cell {
  const r = ratingOf(matrix, cause, stage), { worst, likelihood } = r;
  if (!worst || !likelihood) { const m = chipText(r); return cell(m === 'Matrix' ? '' : m, { muted: true }); }
  if (matrix.categories.length < 2) return filled(worst.risk.color, `${worst.severity.code}${likelihood.code} ${worst.risk.name}`, true);
  return filled(worst.risk.color, matrix.categories.flatMap((c) => { const s = r.severities[c.id], rk = s && rankAt(matrix, likelihood.id, s.id); return rk ? [`${c.name}: ${s.code}${likelihood.code} ${rk.name}`] : []; }).join('\n'), true);
}

export const reportColumns = (entries: Entries): Column[] => layout(hazopOf(entries), matrixOf(entries).stages).filter((c) => !c.hidden);

function hazopBlocks(study: Study): Block[] {
  const { entries, index, report, refs, items, sheets } = study, hazop = hazopOf(entries);
  const cols = layout(hazop, study.matrix.stages).filter((c) => !c.hidden && !report.leftOutColumns.includes(c.id));
  const nodeFields = hazop.nodeFields.filter((f) => !f.hidden), notes = new Map<string, string[]>();
  sheets.forEach(({ sheet, verdict }, i) => { const f = sheet.values[KEY.from] ?? ''; let l = notes.get(f); if (!l) notes.set(f, (l = [])); l.push(`LOPA ${i + 1}: ${shortAnswer(verdict)}`); });
  const widths = [0.05, ...shares(cols).map((s) => (s / 100) * 0.95)];
  const itemRuns = (c: Entry, k: ItemKind): Run[] => linkedItems(entries, index, c.id, k).map(({ item }) => ({ text: `${items.get(item.id)!.ref}  ${item.text}` }));
  const box = (col: Column, c: Entry): Cell =>
    col.type === 'risk' ? ratingCell(study, c, stageOf(col)) :
    col.id === 'cause' ? { runs: [...cell(c.text).runs, ...(notes.get(c.id) ?? []).map((text) => ({ text, muted: true }))] } :
    col.id === 'consequence' ? cell(c.detail) :
    col.id === 'safeguards' ? { runs: itemRuns(c, 'safeguard') } :
    col.id === 'recommendations' ? { runs: itemRuns(c, 'recommendation') } :
    cell(ownText(col, c));

  const out: Block[] = [];
  for (const { node, number } of study.nodes) {
    const facts = [node.detail && `Design intent: ${node.detail}`, ...nodeFields.map((f) => { const v = ownText(f, node); return v && `${f.name}: ${v}`; })].filter(Boolean);
    const rows: Row[] = [], devs = index.childrenOf(node.id);
    for (let d = 0; d < devs.length; d++) {
      const causes = index.childrenOf(devs[d]!.id);
      if (!causes.length && !report.emptyDeviations) continue;
      const nm = `${number}.${d + 1}  ${devs[d]!.text}`;
      rows.push({ band: true, cells: [cell(causes.length ? nm : `${nm} (no causes recorded)`, { bold: true })] });
      for (const c of causes) rows.push({ cells: [cell(refs.get(c.id)!, { muted: true }), ...cols.map((col) => box(col, c))] });
    }
    out.push(hdg(2, `Node ${number}: ${node.text}`));
    if (facts.length) out.push(txt(facts.join('\n')));
    out.push(rows.length ? tbl(widths, ['Ref', ...cols.map((c) => c.name)], rows) : txt('No causes have been recorded for this node.', { muted: true }));
  }
  return out;
}

function lopaBlocks({ entries, index, matrix, refs, sheets }: Study): Block[] {
  const setup = lopaOf(entries), factor = setup.numbers === 'factor';
  const perYear = (v: number | null) => (v === null || !Number.isFinite(v) ? '' : !factor ? `${scientific(v)} /yr` : v > 0 ? `1 in ${times(1 / v).slice(0, -1)} years` : '');
  const credit = (pfd: number) => (!Number.isFinite(pfd) ? '' : !factor ? scientific(pfd) : pfd > 0 ? times(1 / pfd).slice(0, -1) : '');
  const sevMap = new Map(matrix.severities.map((s) => [s.id, s])), extra = setup.columns.filter((c) => !c.hidden), out: Block[] = [];

  sheets.forEach(({ sheet, input, verdict }, i) => {
    const sev = sevMap.get(sheet.values[KEY.severity] ?? ''), from = causeOf(entries, sheet), ref = from?.cause && refs.get(from.cause.id), sum = sumOf(input, setup);
    const facts: [string, string][] = [['Consequence', sheet.detail], ['Severity', sev ? `${sev.code}  ${sev.name}` : ''], ['Initiating event', sheet.values[KEY.event] ?? ''], ['How often it happens', perYear(sum.frequency)], ['Target', perYear(input.target)], ['From the HAZOP', ref ? `Cause ${ref}` : ''], ...extra.map((c): [string, string] => [c.name, ownText(c, sheet)])];
    const mods = rowsOf(index, sheet.id, 'modifier'), layers = rowsOf(index, sheet.id, 'layer');
    const ans = verdict.state === 'met' ? `Target met. Mitigated frequency ${perYear(verdict.mitigated)}.` : verdict.state === 'short' ? `Gap: ${times(verdict.factor)} more risk reduction needed (${silFor(verdict.factor)}). Mitigated frequency ${perYear(verdict.mitigated)}.` : `Not finished: ${verdict.reason}.`;
    out.push(hdg(2, `LOPA ${i + 1}: ${sheet.text}`), tbl([0.22, 0.58], undefined, facts.filter(([, v]) => v).map(([n, v]) => ({ cells: [cell(n, { bold: true }), cell(v)] }))));
    if (setup.showModifiers && mods.length) out.push(tbl([0.62, 0.18], [setup.names.modifiers, 'Chance'], mods.map((m) => ({ cells: [cell(m.text), cell(m.values[KEY.chance] ?? '')] }))));
    out.push(
      layers.length
        ? tbl([0.34, 0.14, 0.32, 0.2], [setup.names.layers, factor ? 'Risk reduction factor' : 'PFD', 'Checks passed', 'Counted'], layers.map((l) => { const g = layerInput(l, setup), why = notCounted(g, setup), pfd = asChance(g.pfd); return { cells: [cell(l.text), cell(pfd === null ? g.pfd : credit(pfd)), cell(setup.checks.filter((c) => g.passed.includes(c.id)).map((c) => c.name).join(', ')), why ? cell(why, { muted: true }) : cell('Yes')] }; }))
        : txt(`No ${setup.names.layers.toLowerCase()} listed.`, { muted: true }),
      txt(ans, { bold: true }),
    );
    if (verdict.state !== 'incomplete') for (const w of verdict.warnings) out.push(txt(`Check: ${w}.`, { muted: true }));
    if (factor && sum.mitigated !== null) out.push(txt('Risk reduction factors multiply: a higher number is better.', { muted: true }));
  });
  return out;
}

function register({ entries, matrix, refs, items }: Study, letter: 'S' | 'R'): Block[] {
  const mine = [...items.values()].filter((i) => i.ref.startsWith(letter)), word = letter === 'R' ? 'Recommendation' : 'Safeguard';
  if (!mine.length) return [txt(`No ${word.toLowerCase()}s were recorded.`, { muted: true })];
  const stage = matrix.stages[0]?.id ?? '', rankIdx = new Map(matrix.risks.map((r, i) => [r.id, i]));
  const worst = (causes: string[]): RiskLevel | undefined => {
    if (!stage) return undefined;
    let best: RiskLevel | undefined, bestIdx = -1;
    for (const id of causes) { const r = ratingOf(matrix, entries.get(id)!, stage).worst?.risk; if (r && (rankIdx.get(r.id) ?? -1) > bestIdx) { bestIdx = rankIdx.get(r.id)!; best = r; } }
    return best;
  };
  return [tbl(letter === 'R' ? [0.06, 0.6, 0.2, 0.14] : [0.06, 0.7, 0.24], ['No.', word, 'For causes', ...(letter === 'R' ? ['Highest risk'] : [])], mine.map(({ ref, item, causes }) => {
    const cells = [cell(ref, { bold: true }), cell(item.text), cell(causes.map((id) => refs.get(id)).join(', '))];
    if (letter === 'R') { const rk = worst(causes); cells.push(rk ? filled(rk.color, rk.name) : cell('')); }
    return { cells };
  }))];
}

function signoff({ words }: Study): Block[] {
  const named = words.team!.split('\n').filter(Boolean);
  return [tbl([0.34, 0.24, 0.28, 0.14], ['Name', 'Role', 'Signature', 'Date'], [...named, ...Array<string>(Math.max(2, 6 - named.length)).fill('')].map((n) => ({ cells: [cell(n || ' '), cell(''), cell(''), cell('')] })))];
}

const BODY: Partial<Record<Section['kind'], (s: Study) => Block[]>> = { matrix: matrixBlocks, summary: summaryBlocks, hazop: hazopBlocks, lopa: lopaBlocks, recommendations: (s) => register(s, 'R'), safeguards: (s) => register(s, 'S'), signoff };
const appHead = (title: string, summary?: string): Block[] => [{ type: 'page' }, hdg(1, title), ...(summary ? [txt(summary, { muted: true })] : [])];
const nodeLabels = (study: Study) => new Map(study.index.nodes.map((n, i) => [n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`]));

function attendanceBlocks(entries: Entries): Block[] {
  const log = sessionsOf(entries);
  if (!log.sessions.length) return [];
  const m = buildAttendanceMatrix(log, entries);
  const out = appHead(`Team Attendance & Qualification Matrix (${m.standard})`, `Nodes Compliant: ${m.compliantNodes} of ${m.totalNodes}  |  Discipline Gaps: ${m.nonCompliantNodes}  |  Unreviewed: ${m.unreviewedNodes}  |  Required Disciplines: ${m.requiredDisciplines.join(', ')}`);
  if (m.rows.length) {
    out.push(tbl([0.2, 0.2, 0.16, 0.28, 0.16], ['Node', 'Sessions Reviewed', 'Disciplines Covered', 'Qualified Attendees', 'Status'], m.rows.map((r) => ({
      cells: [
        cell(`Node ${r.nodeNumber}: ${r.nodeName}`, { bold: true }),
        cell(r.sessions.length ? r.sessions.map((s) => `${s.label} (${s.date})`).join('; ') : 'Not stamped'),
        cell(r.disciplinesCovered.length ? r.disciplinesCovered.join(', ') : 'None'),
        cell(r.attendees.length ? r.attendees.map((a) => { const c = [a.discipline, a.qualifications].filter(Boolean).join(', '); return c ? `${a.name} (${c})` : a.name; }).join('; ') : '—'),
        r.compliant ? pill('#dcfce7', '#166534', 'Compliant') : r.unreviewed ? cell('Unreviewed', { muted: true }) : pill('#fee2e2', '#991b1b', `Missing ${r.missingRequiredDisciplines.join(', ')}`),
      ],
    }))));
  }
  if (m.allAttendees.length) out.push(hdg(2, 'Team Qualifications Roster'), tbl([0.22, 0.2, 0.15, 0.27, 0.16], ['Name', 'Role', 'Discipline', 'Qualifications / Credentials', 'Company'], m.allAttendees.map((a) => ({ cells: [cell(a.name, { bold: true }), cell(a.role || '—'), cell(a.discipline), cell(a.qualifications || '—'), cell(a.company || '—')] }))));
  return out;
}

function parkingBlocks(study: Study): Block[] {
  const { parkingLot } = sessionsOf(study.entries);
  if (!parkingLot.length) return [];
  const nm = nodeLabels(study), open = parkingLot.filter((i) => !i.resolved);
  return [
    ...appHead('Parking Lot & Process Safety Information (PSI) Gaps', `Total Items: ${parkingLot.length} (${open.length} open, ${parkingLot.length - open.length} resolved)  |  Open PSI Gaps: ${open.filter((i) => i.category === 'psi-gap').length}`),
    tbl([0.13, 0.22, 0.29, 0.14, 0.12, 0.1], ['Category', 'Item', 'Detail', 'Linked Node', 'Owner', 'Status'], parkingLot.map((it) => {
      const cat = PARKING_LOT_CATEGORY_LABELS[it.category];
      return { cells: [it.category === 'psi-gap' && !it.resolved ? pill('#fef3c7', '#92400e', cat) : cell(cat, { bold: true }), cell(it.title, { bold: true }), cell(it.detail || '—'), cell(it.nodeId ? (nm.get(it.nodeId) ?? it.nodeId) : 'Study-wide'), cell(it.owner || 'Unassigned'), it.resolved ? pill('#dcfce7', '#166534', 'Resolved') : pill('#fee2e2', '#991b1b', 'Open')] };
    })),
  ];
}

function mocBlocks(study: Study): Block[] {
  const reval = revalidationOf(study.entries);
  if (!reval.mocs.length) return [];
  const nm = nodeLabels(study), meta = [reval.meta.methodology && `Methodology: ${reval.meta.methodology}`, reval.meta.regulatoryBasis && `Basis: ${reval.meta.regulatoryBasis}`, reval.meta.baselineLabel && `Baseline: ${reval.meta.baselineLabel}`, reval.meta.revalidationDate && `Revalidation Date: ${reval.meta.revalidationDate}`].filter(Boolean).join('  |  ');
  return [
    ...appHead('Management of Change (MOC) Register', meta || undefined),
    tbl([0.12, 0.2, 0.1, 0.16, 0.1, 0.1, 0.22], ['MOC #', 'Title', 'Date', 'Affected Nodes', 'Status', 'Reviewer', 'Summary'], reval.mocs.map((m) => {
      const aff = [...new Set([...m.linkedNodeIds.map((id) => nm.get(id) ?? id), ...(m.affectedNodes ? [m.affectedNodes] : [])])], st = m.status.toLowerCase();
      return { cells: [cell(m.mocNumber || '—', { bold: true }), cell(m.title, { bold: true }), cell(m.date || '—'), cell(aff.join('; ') || '—'), st === 'closed' || st === 'implemented' || st === 'approved' ? pill('#dcfce7', '#166534', m.status) : st === 'open' || st === 'in review' ? pill('#fef3c7', '#92400e', m.status) : cell(m.status, { muted: true }), cell(m.reviewer || '—'), cell(m.summary || '—')] };
    })),
  ];
}

function sceBlocks(study: Study, hasBody: boolean): Block[] {
  if (!hasBody || !study.nodes.length) return [];
  const inc = new Set(study.nodes.map((n) => n.node.id));
  const rows = buildSceRegister(study.entries, study.index).map((e) => ({ ...e, nodes: e.nodes.filter((n) => inc.has(n.nodeId)) })).filter((e) => e.nodes.length > 0 || e.lopaLayers.length > 0);
  if (!rows.length) return [];
  return [
    ...appHead('Safety-Critical Equipment (SCE) Register', `Total SCE Tags: ${rows.length}  |  Credited in LOPA: ${rows.filter((r) => r.lopaIplCount > 0).length}  |  Independence Warnings: ${rows.reduce((s, r) => s + r.warningCount, 0)}`),
    tbl([0.12, 0.14, 0.16, 0.08, 0.1, 0.1, 0.3], ['Tag', 'Category', 'Nodes', 'SG / IPL', 'Lowest PFD', 'Max RRF / SIL', 'Suggested Performance Standard'], rows.map((sce) => {
      const tr: Run[] = [{ text: sce.tag, bold: true }, ...(sce.inPid ? [{ text: 'P&ID tagged', muted: true }] : []), ...(sce.warningCount > 0 ? [{ text: `${sce.warningCount} independence warning${sce.warningCount === 1 ? '' : 's'}`, color: '#991b1b', bold: true }] : [])];
      const rs = [sce.maxRrf !== null ? times(sce.maxRrf) : '', sce.silBand ?? ''].filter(Boolean).join(' · ');
      return { cells: [{ runs: tr }, cell(sce.category), cell(sce.nodes.map((n) => `N-${n.nodeNumber}: ${n.nodeName}`).join('; ') || '—'), cell(`${sce.safeguardCount} / ${sce.lopaIplCount}`), cell(sce.lowestPfd !== null ? scientific(sce.lowestPfd) : '—'), cell(rs || '—'), cell(sce.performanceStandard)] };
    })),
  ];
}

function attachmentBlocks(entries: Entries): Block[] {
  const { sections } = formatAttachmentsForReport(attachmentsOf(entries)), out: Block[] = [];
  for (const s of sections) {
    out.push(...appHead(`${s.appendixLabel}: ${s.title}`, [s.categoryLabel, s.filename].filter(Boolean).join(' · ') || undefined));
    if (s.description) out.push(txt(s.description));
    if (s.table?.headers.length) out.push(tbl(s.table.headers.map(() => 1 / s.table!.headers.length), s.table.headers, s.table.rows.map((r) => ({ cells: r.map((v) => cell(v)) }))));
    else if (s.rawMarkdown) out.push(txt(s.rawMarkdown));
    else if (s.paragraphs?.length) for (const p of s.paragraphs) out.push(txt(p));
  }
  return out;
}

export function blocksOf(entries: Entries, studyTitle: string, today: string): Block[] {
  const study = read(entries, studyTitle, today), blocks: Block[] = [];
  for (const s of study.report.sections) {
    if (!s.on) continue;
    if (s.kind === 'cover') { blocks.push(cover(study, s), { type: 'page' }); continue; }
    if (s.kind === 'contents') { if (s.newPage) blocks.push({ type: 'page' }); blocks.push({ type: 'contents', title: fill(s.title, study.words) }); continue; }
    const text = fill(s.text, study.words);
    if ((s.kind === 'text' && !text) || (s.kind === 'lopa' && !study.sheets.length)) continue;
    if (s.newPage) blocks.push({ type: 'page' });
    blocks.push(hdg(1, fill(s.title, study.words)));
    if (text) blocks.push(txt(text));
    blocks.push(...(BODY[s.kind]?.(study) ?? []));
  }
  const hasBody = blocks.length > 0 && study.report.sections.some((s) => s.on && (s.kind === 'hazop' || s.kind === 'lopa' || s.kind === 'summary' || s.kind === 'cover'));
  blocks.push(...attendanceBlocks(entries), ...parkingBlocks(study), ...mocBlocks(study), ...sceBlocks(study, hasBody), ...attachmentBlocks(entries));
  return blocks;
}

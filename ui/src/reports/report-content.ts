// Turns a study into ordered report blocks (headings, paragraphs, tables) shared by PDF and DOCX.
//
// The worksheet is node > deviation > cause > scenario: a cause is written once and each
// scenario beneath it is one consequence, with its own ratings, safeguards, recommendations
// and right-hand columns. Tables print the cause (with its No. and cause-side columns) once,
// as a cell spanning its sub-rows: `Cell.span` on the first sub-row, `Cell.cont` on the rest.
import { readTrackingField } from '../study/tracking';
import { BARRIER_TYPE_LABELS, EFFECTIVENESS_COLORS, EFFECTIVENESS_LABELS, bowtiesOf, type BowtieBarrier } from '../worksheets/bowtie';
import { CHECKLISTS_ID, QUESTION_PRIORITY_LABELS, QUESTION_STATUS_LABELS, checklistsOf, type ChecklistQuestion } from '../checklists/checklists';
import { shares, type Column } from '../study/columns';
import { causeSideColumns, layout, ownText, setupOf as hazopOf, stageOf, valueKey } from '../study/hazop';
import { asChance, causeOf, formatNumber, frequencyWords, KEY, layerInput, notCounted, rowsOf, setupOf as lopaOf, shortAnswer, silFor, sumOf, summarize, times, written } from '../study/lopa';
import { METHOD_CODE_LABELS, cellDisplayText, computeRpn, methodologiesOf, resolveRiskStage, rpnBand, type MethodColumn, type RiskAssessment } from '../worksheets/methodologies';
import { buildIndex, causeCountLabel, consequenceLetter, linkedItems, type Entries, type Entry, type Index, type ItemKind } from '../study/model';
import { pidStudioOf } from '../pid/pid-studio';
import { coverDetailsOf } from '../study/study-details';
import { detailsOf, fill, nodeKey, reportOf, wordsFor, type ReportSetup, type Section } from '../study/report';
import { mocsOf, PRIOR_KIND_NAMES, PRIOR_STATUS_NAMES, priorItemsOf } from '../study/prior';
import { attachmentsOf, formatAttachmentsForReport, revalidationOf } from './revalidation';
import { cell, filled, hdg, pill, tbl, txt, type Block, type Cell, type PageOrientation, type Row, type Run } from './report-blocks';
import { changesBlocks } from './report-changes';
import { chipText, matrixOf, rankAt, ratingOf, type Level, type Matrix, type RiskLevel } from '../study/risk';
import { buildAttendanceMatrix, PARKING_LOT_CATEGORY_LABELS, sessionsOf } from '../study/session-log';
import { filledCauseGroups } from '../study/study-walk';
import { pidImageKey, pidPagesOf } from './pid-pages';
import { DATA_DRIVEN_KINDS, sectionWords, settledReport } from './section-state';
import { buildSceRegister } from '../worksheets/tag-catalog';
import { methodActionsOf } from '../worksheets/method-actions';
import { CHANGED_SINCE, changedSince, decisionLabel, savedSigners } from '../study/sign-off';
import { placedRecommendations, placeOf, REC_KEY } from '../study/recommendations';
import { formatIndependenceJustification } from '../study/tags';

export type { Block, Cell, PageOrientation, Row, Run } from './report-blocks';

export { pidImageKey } from './pid-pages';

/** One consequence of a cause, numbered: letter '' when the cause has one consequence, else a, b, … */
export type SubRow = { scenario: Entry; letter: string; ref: string };
/** A cause, written once, with its consequences. `ref` is the cause's own number (1.1.1). */
export type CauseRows = { cause: Entry; text: string; ref: string; subs: SubRow[] };
export type DeviationRows = { deviation: Entry; number: number; causes: CauseRows[] };
export type NodeRows = { node: Entry; number: number; deviations: DeviationRows[] };

/** `causes` are the SCENARIO ids that link it. */
export type StudyItem = {
  ref: string; item: Entry; causes: string[];
  /** Where it belongs when no cause says so: "Study-level", a node, or a Methods sheet. */
  place?: string;
  /** The node it was put on, when it was put on one. */
  nodeId?: string;
  /** Its own risk ratings, for an action on a Methods sheet. */
  rated?: Pick<Entry, 'values'>;
};

/** The worst rank at one stage among the rows that raised an item. */
export function worstRank({ entries, matrix }: Pick<Study, 'entries' | 'matrix'>, it: StudyItem, stageId: string | undefined): RiskLevel | undefined {
  if (!stageId) return undefined;
  let best: RiskLevel | undefined, bestAt = -1;
  for (const row of it.rated ? [it.rated] : it.causes.map((id) => entries.get(id))) {
    const risk = row && ratingOf(matrix, row, stageId).worst?.risk, at = risk ? matrix.risks.findIndex((r) => r.id === risk.id) : -1;
    if (at > bestAt) { bestAt = at; best = risk; }
  }
  return best;
}

/** What stands for an item's causes: their numbers, or where it belongs. */
export const placeText = (study: Pick<Study, 'refs'>, it: StudyItem): string => it.causes.map((id) => study.refs.get(id)).filter(Boolean).join(', ') || (it.place ?? '');

export type Study = {
  entries: Entries; index: Index; report: ReportSetup; matrix: Matrix; words: Record<string, string>;
  /** The day the report is made, as the caller wrote it. */
  today: string;
  /** Nodes in the report, each with its deviations, causes and consequences (blank causes left out). */
  nodes: NodeRows[];
  /** Number of every cause (1.1.1) and every scenario (1.1.1, or 1.1.1a / 1.1.1b when its cause has several). */
  refs: Map<string, string>;
  /** Each safeguard and recommendation once. */
  items: Map<string, StudyItem>;
  sheets: ReturnType<typeof summarize>;
  /** Every scenario (consequence) in the report, in worksheet order. */
  scenarios: Entry[];
  causeCount: number;
  /** Ids of the cause-side columns (left of Consequence), whose values live on the cause. */
  causeSide: Set<string>;
};

/** "a. Drum overfills" when the cause has several consequences, else the words alone. */
export const lettered = (letter: string, consequence: string): string => (letter ? `${letter}. ${consequence}`.trim() : consequence);

/** What a column says on one sub-row: cause-side columns are read from the cause (legacy rows: the scenario). */
export function columnText(col: Column, cause: Entry, scenario: Entry, causeSide: Set<string>): string {
  const own = causeSide.has(col.id) && cause.values[valueKey(col.id)] !== undefined ? cause : scenario;
  return ownText(col, own);
}

export function read(entries: Entries, studyTitle: string, today: string): Study {
  const index = buildIndex(entries), report = settledReport(reportOf(entries), entries, index), details = detailsOf(entries), matrix = matrixOf(entries);
  const refs = new Map<string, string>(), items: Study['items'] = new Map(), scenarios: Entry[] = [];
  let sg = 0, rec = 0, causeCount = 0;
  const nodes: NodeRows[] = [];
  index.nodes.forEach((node, i) => {
    if (details[nodeKey(node.id)] === 'out') return;
    const number = i + 1;
    const deviations = index.childrenOf(node.id).map((deviation, d): DeviationRows => {
      const causes = filledCauseGroups(index, deviation.id, entries).map((g, c): CauseRows => {
        const ref = `${number}.${d + 1}.${c + 1}`;
        refs.set(g.cause.id, ref);
        causeCount++;
        // Every cause has a consequence; an odd one without any still prints as one row.
        const list = g.scenarios.length ? g.scenarios : [g.cause];
        const subs = list.map((scenario, k): SubRow => {
          const letter = consequenceLetter(k, list.length), sub = { scenario, letter, ref: `${ref}${letter}` };
          refs.set(scenario.id, sub.ref);
          scenarios.push(scenario);
          for (const kind of ['safeguard', 'recommendation'] as ItemKind[]) {
            for (const { item } of linkedItems(entries, index, scenario.id, kind)) {
              const known = items.get(item.id);
              if (known) known.causes.push(scenario.id);
              else items.set(item.id, { ref: kind === 'safeguard' ? `S${++sg}` : `R${++rec}`, item, causes: [scenario.id] });
            }
          }
          return sub;
        });
        return { cause: g.cause, text: g.text, ref, subs };
      });
      return { deviation, number: d + 1, causes };
    });
    nodes.push({ node, number, deviations });
  });
  // Numbered as the register numbers them: see buildRegisters.
  for (const item of placedRecommendations(index)) {
    const at = placeOf(entries, index, item), source = item.values[REC_KEY.source], known = items.get(item.id);
    if (details[nodeKey(at.nodeId)] === 'out') continue;
    const place = source ? `${at.label} (${source})` : at.label;
    if (known) known.place = place;
    else items.set(item.id, { ref: `R${++rec}`, item, causes: [], place, ...(at.nodeId ? { nodeId: at.nodeId } : {}) });
  }
  for (const a of methodActionsOf(entries)) items.set(a.item.id, { ref: `R${++rec}`, item: a.item, causes: [], place: `${a.source}, ${a.groupName}`, rated: a.rated });
  const causeSide = new Set(causeSideColumns(layout(hazopOf(entries), matrix.stages)).map((c) => c.id));
  return { entries, index, report, matrix, words: wordsFor(coverDetailsOf(entries), studyTitle, today), today, nodes, refs, items, sheets: summarize(entries, index), scenarios, causeCount, causeSide };
}

/** "2 causes, 3 consequences" for the whole report. */
export const studyCountLabel = (study: Pick<Study, 'causeCount' | 'scenarios'>): string => causeCountLabel(study.causeCount, study.scenarios.length);

function cover({ words }: Study, section: Section): Block {
  const facts: [string, string][] = [['Client', words.client!], ['Site or unit', words.site!], ['Facility', words.facility!], ['Project number', words.project!], ['Revision', words.revision!], ['Date', words.date!], ['Facilitator', words.facilitator!], ['Scribe', words.scribe!], ['Team', words.team!]];
  return { type: 'cover', kicker: fill(section.title, words), title: words.title!, subtitle: words.subtitle!, facts: facts.filter(([, v]) => v), text: fill(section.text, words) };
}

function matrixBlocks({ matrix, entries }: Study): Block[] {
  const writing = lopaOf(entries);
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse(), across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const rows: Row[] = down.map((r) => ({ cells: [cell(`${r.code}  ${r.name}`, { bold: true }), ...across.map((c) => { const rk = matrix.severityOnRows ? rankAt(matrix, c.id, r.id) : rankAt(matrix, r.id, c.id); return rk ? filled(rk.color, rk.name) : cell(''); })] }));
  const sh = 1 / (across.length + 1.4);
  const scale = (levels: Level[], extra: (l: Level) => string, head: string): Block => {
    const meant = levels.some((l) => extra(l));
    return tbl(meant ? [0.08, 0.2, 0.72] : [0.08, 0.2], ['Code', head, ...(meant ? ['What it means'] : [])], levels.map((l) => ({ cells: [cell(l.code, { bold: true }), cell(l.name), ...(meant ? [cell(extra(l))] : [])] })));
  };
  return [
    ...(matrix.examples ? [txt('What the levels mean is example wording. Change it in Study setup, Risk matrix.', { muted: true })] : []),
    tbl([sh * 1.4, ...across.map(() => sh)], [matrix.severityOnRows ? 'Severity / Frequency' : 'Frequency / Severity', ...across.map((l) => `${l.code}  ${l.name}`)], rows),
    tbl([0.2, 0.8], ['Risk rank', 'What is required'], [...matrix.risks].reverse().map((r) => ({ cells: [filled(r.color, r.name, true), cell(r.action)] }))),
    scale(matrix.severities, (l) => [l.description, ...matrix.categories.map((c) => (l.byCategory[c.id] ? `${c.name}: ${l.byCategory[c.id]}` : ''))].filter(Boolean).join('\n'), 'Severity'),
    scale(matrix.likelihoods, (l) => [l.description, l.perYear === null ? '' : `About ${frequencyWords(l.perYear, writing)}`].filter(Boolean).join('\n'), 'Frequency'),
  ];
}

function summaryBlocks(study: Study): Block[] {
  const { matrix, nodes, items, sheets, scenarios, causeCount } = study;
  let devs = 0, sg = 0, rec = 0;
  for (const n of nodes) devs += n.deviations.length;
  for (const i of items.values()) if (i.ref.startsWith('S')) sg++; else if (i.ref.startsWith('R')) rec++;
  const facts: [string, number | string][] = [
    ['Nodes', nodes.length],
    ['Deviations', devs],
    ['Causes', causeCount],
    ['Consequences', scenarios.length],
    ['Safeguards', sg],
    ['Recommendations', rec],
    ['LOPA sheets', sheets.length],
  ];
  if (sheets.length) facts.push(['LOPA sheets with target met', `${sheets.filter((s) => s.verdict.state === 'met').length} of ${sheets.length}`]);
  const stCounts = matrix.stages.map((st) => {
    const m = new Map<string, number>(); let un = 0;
    for (const sc of scenarios) { const id = ratingOf(matrix, sc, st.id).worst?.risk.id; if (id) m.set(id, (m.get(id) ?? 0) + 1); else un++; }
    return { m, un };
  });
  return [
    txt(`${studyCountLabel(study)} across ${nodes.length} ${nodes.length === 1 ? 'node' : 'nodes'} and ${devs} ${devs === 1 ? 'deviation' : 'deviations'}.`, { muted: true }),
    tbl([0.3, 0.12], ['In this study', 'Number'], facts.map(([n, v]) => ({ cells: [cell(n), cell(String(v))] }))),
    tbl([0.3, ...matrix.stages.map(() => 0.16)], ['Consequences by risk rank', ...matrix.stages.map((s) => s.name)], [
      ...[...matrix.risks].reverse().map((r) => ({ cells: [filled(r.color, r.name, true), ...stCounts.map(({ m }) => cell(String(m.get(r.id) ?? 0)))] })),
      { cells: [cell('Not rated'), ...stCounts.map(({ un }) => cell(String(un)))] },
    ]),
  ];
}

function ratingCell({ matrix }: Study, scenario: Entry, stage: string): Cell {
  const r = ratingOf(matrix, scenario, stage), { worst, likelihood } = r;
  if (!worst || !likelihood) { const m = chipText(r); return cell(m === 'Matrix' ? '' : m, { muted: true }); }
  if (matrix.categories.length < 2) return filled(worst.risk.color, `${worst.severity.code}${likelihood.code} ${worst.risk.name}`, true);
  return filled(worst.risk.color, matrix.categories.flatMap((c) => { const s = r.severities[c.id], rk = s && rankAt(matrix, likelihood.id, s.id); return rk ? [`${c.name}: ${s.code}${likelihood.code} ${rk.name}`] : []; }).join('\n'), true);
}

export const reportColumns = (entries: Entries): Column[] => layout(hazopOf(entries), matrixOf(entries).stages).filter((c) => !c.hidden);

function hazopBlocks(study: Study): Block[] {
  const { entries, index, report, items, sheets, causeSide } = study, hazop = hazopOf(entries);
  const cols = layout(hazop, study.matrix.stages).filter((c) => !c.hidden && !report.leftOutColumns.includes(c.id));
  const nodeFields = hazop.nodeFields.filter((f) => !f.hidden), notes = new Map<string, string[]>();
  sheets.forEach(({ sheet, verdict }, i) => { const f = sheet.values[KEY.from] ?? ''; let l = notes.get(f); if (!l) notes.set(f, (l = [])); l.push(`LOPA ${i + 1}: ${shortAnswer(verdict)}`); });
  const widths = [0.05, ...shares(cols).map((s) => (s / 100) * 0.95)];
  const hasConsequenceCol = cols.some((c) => c.id === 'consequence');
  const itemRuns = (sc: Entry, k: ItemKind): Run[] => linkedItems(entries, index, sc.id, k).map(({ item }) => ({ text: `${items.get(item.id)!.ref}  ${item.text}` }));
  const spanFlags = (n: number, k: number): Pick<Cell, 'span' | 'cont'> => (n <= 1 ? {} : k === 0 ? { span: n } : { cont: true });

  const out: Block[] = [];
  for (const { node, number, deviations } of study.nodes) {
    const facts = [node.detail && `Design intent: ${node.detail}`, ...nodeFields.map((f) => { const v = ownText(f, node); return v && `${f.name}: ${v}`; })].filter(Boolean);
    const rows: Row[] = [];
    for (const { deviation, number: devNum, causes } of deviations) {
      if (!causes.length && !report.emptyDeviations) continue;
      const nm = `${number}.${devNum}  ${deviation.text}`;
      rows.push({ band: true, cells: [cell(causes.length ? nm : `${nm} (no causes recorded)`, { bold: true })] });
      for (const causeRow of causes) {
        const n = causeRow.subs.length;
        causeRow.subs.forEach((sub, k) => {
          const sf = spanFlags(n, k);
          const lopaRuns = (notes.get(sub.scenario.id) ?? []).map((text): Run => ({ text, muted: true }));
          const refCell: Cell = { ...cell(causeRow.ref, { muted: true }), ...sf };
          const cells = cols.map((col): Cell => {
            if (col.type === 'risk') return ratingCell(study, sub.scenario, stageOf(col));
            if (col.id === 'cause') {
              const extra = !hasConsequenceCol ? lopaRuns : [];
              return { runs: [...cell(causeRow.text).runs, ...extra], ...sf };
            }
            if (col.id === 'consequence') {
              return { runs: [...cell(lettered(sub.letter, sub.scenario.detail)).runs, ...lopaRuns] };
            }
            if (col.id === 'safeguards') return { runs: itemRuns(sub.scenario, 'safeguard') };
            if (col.id === 'recommendations') return { runs: itemRuns(sub.scenario, 'recommendation') };
            const base = cell(columnText(col, causeRow.cause, sub.scenario, causeSide));
            return causeSide.has(col.id) ? { ...base, ...sf } : base;
          });
          rows.push({ cells: [refCell, ...cells], ...(n > 1 && k === 0 ? { group: n } : {}), ...(k > 0 ? { sub: true } : {}) });
        });
      }
    }
    out.push(hdg(2, `Node ${number}: ${node.text}`));
    if (facts.length) out.push(txt(facts.join('\n')));
    out.push(rows.length ? tbl(widths, ['No.', ...cols.map((c) => c.name)], rows) : txt('No causes have been recorded for this node.', { muted: true }));
  }
  return out;
}

function lopaBlocks({ entries, index, matrix, refs, sheets }: Study): Block[] {
  const setup = lopaOf(entries), factor = setup.numbers === 'factor';
  const perYear = (v: number | null) => (v === null || !Number.isFinite(v) ? '' : !factor ? `${formatNumber(v, setup.looks)} /yr` : v > 0 ? `1 in ${times(1 / v).slice(0, -1)} years` : '');
  const credit = (pfd: number) => (!Number.isFinite(pfd) ? '' : !factor ? formatNumber(pfd, setup.looks) : pfd > 0 ? times(1 / pfd).slice(0, -1) : '');
  const sevMap = new Map(matrix.severities.map((s) => [s.id, s])), extra = setup.columns.filter((c) => !c.hidden), out: Block[] = [];

  sheets.forEach(({ sheet, input, verdict, independenceWarnings }, i) => {
    const sev = sevMap.get(sheet.values[KEY.severity] ?? ''), from = causeOf(entries, sheet), ref = from?.cause && refs.get(from.cause.id), sum = sumOf(input, setup);
    const facts: [string, string][] = [['Consequence', sheet.detail], ['Severity', sev ? `${sev.code}  ${sev.name}` : ''], ['Initiating event', sheet.values[KEY.event] ?? ''], ['How often it happens', perYear(sum.frequency)], ['Target', perYear(input.target)], ['From the HAZOP', ref ? `Scenario ${ref}` : ''], ...extra.map((c): [string, string] => [c.name, ownText(c, sheet)])];
    const mods = rowsOf(index, sheet.id, 'modifier'), layers = rowsOf(index, sheet.id, 'layer');
    const ans =
      verdict.state === 'met'
        ? `Target met. Mitigated frequency ${perYear(verdict.mitigated)}.`
        : verdict.state === 'check'
          ? `Check independence — ${verdict.reason} Mitigated frequency ${perYear(verdict.mitigated)}.`
          : verdict.state === 'short'
            ? `Gap: ${times(verdict.factor)} more risk reduction needed (${silFor(verdict.factor)}). Mitigated frequency ${perYear(verdict.mitigated)}.`
            : `Not finished: ${verdict.reason}.`;
    out.push(hdg(2, `LOPA ${i + 1}: ${sheet.text}`), tbl([0.22, 0.58], undefined, facts.filter(([, v]) => v).map(([n, v]) => ({ cells: [cell(n, { bold: true }), cell(v)] }))));
    if (setup.showModifiers && mods.length) out.push(tbl([0.62, 0.18], [setup.names.modifiers, factor ? 'Reduction factor' : 'Chance'], mods.map((m) => ({ cells: [cell(m.text), cell(written(m.values[KEY.chance] ?? '', setup))] }))));
    out.push(
      layers.length
        ? tbl([0.34, 0.14, 0.32, 0.2], [setup.names.layers, factor ? 'Risk reduction factor' : 'PFD', 'Checks passed', 'Counted'], layers.map((l) => { const g = layerInput(l, setup), why = notCounted(g, setup), pfd = asChance(g.pfd); return { cells: [cell(l.text), cell(pfd === null ? g.pfd : credit(pfd)), cell(setup.checks.filter((c) => g.passed.includes(c.id)).map((c) => c.name).join(', ')), why ? cell(why, { muted: true }) : cell('Yes')] }; }))
        : txt(`No ${setup.names.layers.toLowerCase()} listed.`, { muted: true }),
      txt(ans, { bold: true }),
    );
    if (verdict.state !== 'incomplete') for (const w of verdict.warnings) out.push(txt(`Check: ${w}.`, { muted: true }));
    for (const tw of independenceWarnings) {
      if (tw.resolved) {
        out.push(txt(`Independence justified (${tw.tagOrFamily}): ${formatIndependenceJustification(tw)}`, { muted: true }));
      } else {
        out.push(txt(`Independence warning: ${tw.message}`, { bold: tw.severity === 'error', muted: tw.severity !== 'error' }));
      }
    }
    if (factor && sum.mitigated !== null) out.push(txt('Risk reduction factors multiply: a higher number is better.', { muted: true }));
  });
  return out;
}

function register(study: Study, letter: 'S' | 'R'): Block[] {
  const { matrix, items } = study;
  const mine = [...items.values()].filter((i) => i.ref.startsWith(letter)), word = letter === 'R' ? 'Recommendation' : 'Safeguard';
  if (!mine.length) return [txt(`No ${word.toLowerCase()}s were recorded.`, { muted: true })];
  return [tbl(
    letter === 'R' ? [0.06, 0.36, 0.13, 0.11, 0.13, 0.11, 0.1] : [0.06, 0.7, 0.24],
    ['No.', word, 'For scenarios', ...(letter === 'R' ? ['Highest risk', 'Owner', 'Due', 'Status'] : [])],
    mine.map((it) => {
      const { ref, item } = it, cells = [cell(ref, { bold: true }), cell(item.text), cell(placeText(study, it))];
      if (letter === 'R') {
        const rk = worstRank(study, it, matrix.stages[0]?.id);
        cells.push(
          rk ? filled(rk.color, rk.name) : cell(''),
          cell(readTrackingField(item.values, 'owner').trim()),
          cell(readTrackingField(item.values, 'dueDate').trim()),
          cell(readTrackingField(item.values, 'status').trim() || 'Open'),
        );
      }
      return { cells };
    }),
  )];
}

function signoff({ words, entries }: Study): Block[] {
  const signers = savedSigners(entries);
  if (signers.length) {
    return [tbl([0.2, 0.18, 0.28, 0.22, 0.12], ['Name', 'Role', 'Decision', 'Signature', 'Date'], signers.map((s) => {
      const decision: Run[] = s.decision === 'notYet' ? [] : [{ text: decisionLabel(s.decision), bold: true }];
      if (changedSince(entries, s)) decision.push({ text: `${CHANGED_SINCE}.` });
      if (s.comment.trim()) decision.push({ text: s.comment.trim() });
      return { minLines: 3, cells: [cell(s.name || ' '), cell(s.role), { runs: decision }, cell(''), cell(s.date)] };
    }))];
  }
  const team = words.team!.split('\n').filter(Boolean);
  const leads = (names: string, role: string) => names.split(';').map((n) => n.trim()).filter((n) => n && !team.some((line) => line.toLowerCase().includes(n.toLowerCase()))).map((n): [string, string] => [n, role]);
  const named: [string, string][] = [...leads(words.facilitator!, 'Facilitator'), ...leads(words.scribe!, 'Scribe'), ...team.map((n): [string, string] => [n, ''])];
  const blank = Array.from({ length: Math.max(2, 6 - named.length) }, (): [string, string] => ['', '']);
  return [tbl([0.34, 0.24, 0.28, 0.14], ['Name', 'Role', 'Signature', 'Date'], [...named, ...blank].map(([n, role]) => ({ cells: [cell(n || ' '), cell(role), cell(''), cell('')] })))];
}

const BODY: Partial<Record<Section['kind'], (s: Study, hasBody: boolean, rawHasKind: boolean, section: Section) => Block[]>> = {
  matrix: (s) => matrixBlocks(s),
  summary: (s) => summaryBlocks(s),
  hazop: (s) => hazopBlocks(s),
  lopa: (s) => lopaBlocks(s),
  recommendations: (s) => register(s, 'R'),
  safeguards: (s) => register(s, 'S'),
  signoff: (s) => signoff(s),
  changes: (s, _hasBody, _rawHasKind, section) => changesBlocks(s, section.depth === 'summary' ? 'summary' : 'full'),
  attendance: (s) => attendanceBlocks(s.entries),
  parkinglot: (s) => parkingBlocks(s),
  moc: (s) => mocBlocks(s),
  prior: (s) => priorBlocks(s),
  sce: (s, hasBody, rawHasKind) => sceBlocks(s, hasBody || rawHasKind),
  attachments: (s) => attachmentBlocks(s.entries),
  checklists: (s) => checklistBlocks(s.entries),
  bowties: (s) => bowtieBlocks(s.entries),
  methodologies: (s) => methodologyBlocks(s.entries),
};
const nodeLabels = (study: Study) => new Map(study.index.nodes.map((n, i) => [n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`]));

function attendanceBlocks(entries: Entries): Block[] {
  const log = sessionsOf(entries);
  if (!log.sessions.length) return [];
  const m = buildAttendanceMatrix(log, entries);
  const out: Block[] = [txt(`${m.standard}  |  Required Disciplines Present: ${m.compliantNodes} of ${m.totalNodes}  |  Missing Disciplines: ${m.nonCompliantNodes}  |  Unreviewed: ${m.unreviewedNodes}  |  Required Disciplines: ${m.requiredDisciplines.length ? m.requiredDisciplines.join(', ') : 'None configured'}`, { muted: true })];
  if (m.rows.length) {
    out.push(tbl([0.2, 0.2, 0.16, 0.28, 0.16], ['Node', 'Sessions Reviewed', 'Disciplines Covered', 'Qualified Attendees', 'Discipline Status'], m.rows.map((r) => ({
      cells: [
        cell(`Node ${r.nodeNumber}: ${r.nodeName}`, { bold: true }),
        cell(r.sessions.length ? r.sessions.map((s) => `${s.label} (${s.date})`).join('; ') : 'No session'),
        cell(r.disciplinesCovered.length ? r.disciplinesCovered.join(', ') : 'None'),
        cell(r.attendees.length ? r.attendees.map((a) => { const c = [a.discipline, a.qualifications].filter(Boolean).join(', '); return c ? `${a.name} (${c})` : a.name; }).join('; ') : '—'),
        r.compliant ? pill('#dcfce7', '#166534', 'Required disciplines present') : r.unreviewed ? cell('Unreviewed', { muted: true }) : pill('#fee2e2', '#991b1b', `Missing: ${r.missingRequiredDisciplines.join(', ')}`),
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
    txt(`Total Items: ${parkingLot.length} (${open.length} open, ${parkingLot.length - open.length} resolved)  |  Open PSI Gaps: ${open.filter((i) => i.category === 'psi-gap').length}`, { muted: true }),
    tbl([0.13, 0.22, 0.29, 0.14, 0.12, 0.1], ['Category', 'Item', 'Detail', 'Linked Node', 'Owner', 'Status'], parkingLot.map((it) => {
      const cat = PARKING_LOT_CATEGORY_LABELS[it.category];
      return { cells: [it.category === 'psi-gap' && !it.resolved ? pill('#fef3c7', '#92400e', cat) : cell(cat, { bold: true }), cell(it.title, { bold: true }), cell(it.detail || '—'), cell(it.nodeId ? (nm.get(it.nodeId) ?? it.nodeId) : 'Study-wide'), cell(it.owner || 'Unassigned'), it.resolved ? pill('#dcfce7', '#166534', 'Resolved') : pill('#fee2e2', '#991b1b', 'Open')] };
    })),
  ];
}

function mocBlocks(study: Study): Block[] {
  const reval = revalidationOf(study.entries), mocs = mocsOf(study.entries);
  if (!mocs.length) return [];
  const nm = nodeLabels(study), meta = [reval.meta.methodology && `Methodology: ${reval.meta.methodology}`, reval.meta.regulatoryBasis && `Basis: ${reval.meta.regulatoryBasis}`, reval.meta.baselineLabel && `Baseline: ${reval.meta.baselineLabel}`, reval.meta.revalidationDate && `Revalidation Date: ${reval.meta.revalidationDate}`].filter(Boolean).join('  |  ');
  return [
    ...(meta ? [txt(meta, { muted: true })] : []),
    tbl([0.12, 0.2, 0.1, 0.16, 0.1, 0.1, 0.22], ['MOC #', 'Title', 'Date', 'Affected Nodes', 'Status', 'Reviewer', 'Summary'], mocs.map((m) => {
      const aff = [...new Set([...m.linkedNodeIds.map((id) => nm.get(id) ?? id), ...(m.affectedNodes ? [m.affectedNodes] : [])])], st = m.status.toLowerCase();
      return { cells: [cell(m.mocNumber || '—', { bold: true }), cell(m.title, { bold: true }), cell(m.date || '—'), cell(aff.join('; ') || '—'), st === 'closed' || st === 'implemented' || st === 'approved' ? pill('#dcfce7', '#166534', m.status) : st === 'open' || st === 'in review' || st === 'verify in meeting' ? pill('#fef3c7', '#92400e', m.status) : cell(m.status, { muted: true }), cell(m.reviewer || '—'), cell(m.summary || '—')] };
    })),
  ];
}

export function priorBlocks(study: Study): Block[] {
  const items = priorItemsOf(study.entries);
  if (!items.length) return [];
  const nm = nodeLabels(study);
  return [tbl([0.15, 0.1, 0.38, 0.15, 0.11, 0.11], ['Kind', 'No.', 'Item', 'Node', 'Status in the last study', 'Status now'], items.map((p) => ({
    cells: [cell(PRIOR_KIND_NAMES[p.kind]), cell(p.refCode || '—', { bold: true }), cell(p.summary), cell((p.linkedNodeId && nm.get(p.linkedNodeId)) || '—'), cell(p.lastStatus || '—'), p.status === 'closed' ? pill('#dcfce7', '#166534', PRIOR_STATUS_NAMES.closed) : pill('#fef3c7', '#92400e', PRIOR_STATUS_NAMES[p.status])],
  })))];
}

function sceBlocks(study: Study, allowed: boolean): Block[] {
  if (!allowed || !study.nodes.length) return [];
  const { looks } = lopaOf(study.entries);
  const inc = new Set(study.nodes.map((n) => n.node.id));
  const rows = buildSceRegister(study.entries, study.index).map((e) => ({ ...e, nodes: e.nodes.filter((n) => inc.has(n.nodeId)) })).filter((e) => e.nodes.length > 0 || e.lopaLayers.length > 0);
  if (!rows.length) return [];
  return [
    txt(`Total SCE Tags: ${rows.length}  |  Credited in LOPA: ${rows.filter((r) => r.lopaIplCount > 0).length}  |  Independence Warnings: ${rows.reduce((s, r) => s + r.warningCount, 0)}`, { muted: true }),
    tbl([0.12, 0.14, 0.16, 0.08, 0.1, 0.1, 0.3], ['Tag', 'Category', 'Nodes', 'SG / IPL', 'Lowest PFD', 'Max RRF / SIL', 'Suggested Performance Standard'], rows.map((sce) => {
      const tr: Run[] = [{ text: sce.tag, bold: true }, ...(sce.inPid ? [{ text: 'P&ID tagged', muted: true }] : []), ...(sce.warningCount > 0 ? [{ text: `${sce.warningCount} independence warning${sce.warningCount === 1 ? '' : 's'}`, color: '#991b1b', bold: true }] : [])];
      const rs = [sce.maxRrf !== null ? times(sce.maxRrf) : '', sce.silBand ?? ''].filter(Boolean).join(' · ');
      return { cells: [{ runs: tr }, cell(sce.category), cell(sce.nodes.map((n) => `N-${n.nodeNumber}: ${n.nodeName}`).join('; ') || '—'), cell(`${sce.safeguardCount} / ${sce.lopaIplCount}`), cell(sce.lowestPfd !== null ? formatNumber(sce.lowestPfd, looks) : '—'), cell(rs || '—'), cell(sce.performanceStandard)] };
    })),
  ];
}

function checklistBlocks(entries: Entries): Block[] {
  if (!entries.has(CHECKLISTS_ID)) return [];
  const { checklists } = checklistsOf(entries);
  if (!checklists.length) return [];
  const out: Block[] = [];
  const fmtAns = (q: ChecklistQuestion) => {
    const r = q.answer.trim(), l = r.toLowerCase();
    if (q.type === 'yes-no-na' && (l === 'yes' || l === 'no' || l === 'na' || l === 'n/a')) return l === 'yes' ? 'Yes' : l === 'no' ? 'No' : 'N/A';
    if (q.type === 'pass-fail' && (l === 'pass' || l === 'fail' || l === 'na' || l === 'n/a')) return l === 'pass' ? 'Pass' : l === 'fail' ? 'Fail' : 'N/A';
    return r;
  };
  for (const cl of checklists) {
    out.push(hdg(2, cl.standard ? `${cl.title} (${cl.standard})` : cl.title));
    if (cl.description.trim()) out.push(txt(cl.description.trim()));
    const c = { compliant: 0, gap: 0, na: 0, unanswered: 0 };
    for (const q of cl.questions) c[q.status]++;
    out.push(txt(`Total: ${cl.questions.length}  |  Compliant: ${c.compliant}  |  Gaps: ${c.gap}  |  N/A: ${c.na}  |  Unanswered: ${c.unanswered}`, { muted: true }));
    if (!cl.questions.length) { out.push(txt('No questions recorded in this checklist.', { muted: true })); continue; }
    out.push(tbl([0.14, 0.3, 0.1, 0.11, 0.25, 0.1], ['Section', 'Question', 'Answer', 'Status', 'Evidence / Notes', 'Priority'], cl.questions.map((q) => {
      const sl = QUESTION_STATUS_LABELS[q.status];
      const st: Cell = q.status === 'gap' ? pill('#fee2e2', '#991b1b', sl) : q.status === 'compliant' ? pill('#dcfce7', '#166534', sl) : q.status === 'na' ? { fill: '#f1f5f9', runs: [{ text: sl, color: '#475569' }] } : cell(sl, { muted: true });
      const ev: Run[] = [];
      if (q.evidence.trim()) ev.push({ text: `Evidence: ${q.evidence.trim()}` });
      if (q.notes.trim()) ev.push({ text: q.evidence.trim() ? `Notes: ${q.notes.trim()}` : q.notes.trim() });
      if (q.recommendationText?.trim()) ev.push({ text: `Rec: ${q.recommendationText.trim()}`, muted: true });
      const pl = q.priority ? QUESTION_PRIORITY_LABELS[q.priority] : '';
      const pr: Cell = !q.priority ? { runs: [] } : q.priority === 'high' ? cell(pl, { color: '#b91c1c', bold: true }) : q.priority === 'medium' ? cell(pl, { color: '#b45309', bold: true }) : cell(pl, { muted: true });
      return { cells: [cell(q.section, { bold: true }), cell(q.prompt), cell(fmtAns(q)), st, { runs: ev }, pr] };
    })));
  }
  return out;
}

function bowtieBlocks(entries: Entries): Block[] {
  const { diagrams } = bowtiesOf(entries);
  if (!diagrams.length) return [];
  const out: Block[] = [];
  const bCells = (b: BowtieBarrier): [Cell, Cell, Cell, Cell] => {
    const runs: Run[] = [{ text: b.title || 'Barrier', bold: true }], meta = [b.owner.trim() && `Owner: ${b.owner.trim()}`, b.pfd?.trim() && `PFD: ${b.pfd.trim()}`].filter(Boolean);
    if (meta.length) runs.push({ text: meta.join(' · '), muted: true });
    const c = EFFECTIVENESS_COLORS[b.effectiveness], deg: Run[] = [];
    for (const df of b.degradationFactors) { deg.push({ text: `• ${df.factor}` }); if (df.controls.length) deg.push({ text: `  Controls: ${df.controls.join('; ')}`, muted: true }); }
    return [{ runs }, cell(BARRIER_TYPE_LABELS[b.barrierType]), pill(c.tint, c.ink, EFFECTIVENESS_LABELS[b.effectiveness]), { runs: deg }];
  };
  const sideTable = <T extends { title: string; barriers: BowtieBarrier[] }>(items: T[], emptyTxt: string, noBarTxt: string, head: string[], c2Fn: (it: T) => Cell): Block => {
    if (!items.length) return txt(emptyTxt, { muted: true });
    const rows: Row[] = [];
    for (const it of items) {
      const c2 = c2Fn(it);
      if (!it.barriers.length) rows.push({ cells: [cell(it.title, { bold: true }), c2, cell(noBarTxt, { muted: true }), { runs: [] }, { runs: [] }, { runs: [] }] });
      else it.barriers.forEach((b, bi) => rows.push({ cells: [cell(it.title, bi === 0 ? { bold: true } : { muted: true }), bi === 0 ? c2 : { runs: [] }, ...bCells(b)] }));
    }
    return tbl([0.2, 0.1, 0.22, 0.11, 0.12, 0.25], head, rows);
  };
  for (const d of diagrams) {
    const def = (el: { title: string; description: string }, fb: string): Run[] => [{ text: el.title || fb, bold: true }, ...(el.description.trim() ? [{ text: el.description.trim(), muted: true }] : [])];
    out.push(
      hdg(2, d.name || 'Untitled Bowtie'),
      tbl([0.22, 0.78], ['Bowtie Element', 'Definition'], [{ cells: [pill('#fef3c7', '#92400e', 'Hazard'), { runs: def(d.hazard, 'Not filled in') }] }, { cells: [pill('#fee2e2', '#991b1b', 'Top Event'), { runs: def(d.topEvent, 'Not filled in') }] }]),
      sideTable(d.threats, 'No threats recorded for this Bowtie diagram.', 'No preventive barriers', ['Threat', 'Frequency', 'Preventive Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'], (t) => cell(t.frequency ?? '')),
      sideTable(d.consequences, 'No consequences recorded for this Bowtie diagram.', 'No mitigative barriers', ['Consequence', 'Severity', 'Mitigative Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'], (c) => (c.severity && c.riskColor ? filled(c.riskColor, c.severity, true) : cell(c.severity ?? ''))),
    );
  }
  return out;
}

const RPN_PAL = { critical: { fill: '#fee2e2', color: '#991b1b' }, high: { fill: '#ffedd5', color: '#9a3412' }, medium: { fill: '#fef3c7', color: '#92400e' }, low: { fill: '#dcfce7', color: '#166534' } } as const;

function methodologyBlocks(entries: Entries): Block[] {
  const { assessments } = methodologiesOf(entries);
  if (!assessments.length) return [];
  const matrix = matrixOf(entries), out: Block[] = [];
  const riskCell = (col: MethodColumn, rv: Record<string, string>): Cell => {
    const r = ratingOf(matrix, { values: rv }, resolveRiskStage(matrix, col).id), { worst, likelihood } = r;
    if (!worst || !likelihood) return { runs: [] };
    const t = matrix.categories.length < 2 ? `${worst.severity.code}${likelihood.code} ${worst.risk.name}` : matrix.categories.flatMap((c) => { const s = r.severities[c.id], rk = s && rankAt(matrix, likelihood.id, s.id); return rk ? [`${c.name}: ${s.code}${likelihood.code} ${rk.name}`] : []; }).join('\n');
    return filled(worst.risk.color, t, true);
  };
  for (const a of assessments as RiskAssessment[]) {
    out.push(hdg(2, `${a.title} (${METHOD_CODE_LABELS[a.schema.code] ?? a.schema.code})`));
    if (a.schema.description.trim()) out.push(txt(a.schema.description.trim(), { muted: true }));
    const cols = a.schema.columns;
    if (!cols.length) { out.push(txt('No columns defined for this assessment.', { muted: true })); continue; }
    const rows: Row[] = [];
    for (const g of a.groups) {
      rows.push({ band: true, cells: [cell(g.description.trim() ? `${g.name} — ${g.description.trim()}` : g.name, { bold: true })] });
      if (!g.rows.length) { rows.push({ band: true, cells: [cell('No items recorded.', { muted: true })] }); continue; }
      for (const row of g.rows) {
        rows.push({
          cells: cols.map((col): Cell => {
            if (col.type === 'risk') return riskCell(col, row.riskValues);
            if (col.type === 'rpn') {
              const rpn = computeRpn(a.schema, row);
              if (rpn === null) return { runs: [] };
              const b = rpnBand(rpn), s = b === 'none' ? null : RPN_PAL[b];
              return s ? pill(s.fill, s.color, String(rpn)) : cell(String(rpn), { bold: true });
            }
            const t = cellDisplayText(a.schema, col, row, matrix);
            return (col.type === 'controls' || col.type === 'actions') && t.includes('\n') ? { runs: t.split('\n').map((s) => s.trim()).filter(Boolean).map((x) => ({ text: `• ${x}` })) } : cell(t);
          }),
        });
      }
    }
    const ws = cols.map((c) => (c.width === 'wide' ? 3 : c.width === 'narrow' ? 1 : 2)), wSum = ws.reduce((x, y) => x + y, 0) || 1;
    out.push(tbl(ws.map((w) => w / wSum), cols.map((c) => c.name), rows));
  }
  return out;
}

function attachmentBlocks(entries: Entries): Block[] {
  const { sections } = formatAttachmentsForReport(attachmentsOf(entries)), out: Block[] = [];
  for (const s of sections) {
    out.push(hdg(2, `${s.appendixLabel}: ${s.title}`));
    const meta = [s.categoryLabel, s.filename].filter(Boolean).join(' · ');
    if (meta) out.push(txt(meta, { muted: true }));
    if (s.description) out.push(txt(s.description));
    if (s.table?.headers.length) out.push(tbl(s.table.headers.map(() => 1 / s.table!.headers.length), s.table.headers, s.table.rows.map((r) => ({ cells: r.map((v) => cell(v)) }))));
    else if (s.rawMarkdown) out.push(txt(s.rawMarkdown));
    else if (s.paragraphs?.length) for (const p of s.paragraphs) out.push(txt(p));
  }
  return out;
}

function rawSectionKinds(entries: Entries): Set<Section['kind']> {
  const rec = entries.get('setup:report');
  if (!rec) return new Set();
  try {
    const parsed = JSON.parse(rec.detail) as { sections?: { kind?: Section['kind'] }[] };
    return new Set((parsed.sections ?? []).map((s) => s.kind).filter((k): k is Section['kind'] => Boolean(k)));
  } catch {
    return new Set();
  }
}

/** Parses pipe-separated (`a | b`) or tab-separated text into a report table block. */
export function parseCustomTable(raw: string): { head?: string[]; rows: Row[]; widths: number[] } {
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return { rows: [], widths: [1] };
  const usesPipe = lines.some((l) => l.includes('|'));
  const parsed: string[][] = [];
  for (const line of lines) {
    let parts = usesPipe ? line.split('|').map((c) => c.trim()) : line.split('\t').map((c) => c.trim());
    if (usesPipe && parts.length > 1 && parts[0] === '') parts = parts.slice(1);
    if (usesPipe && parts.length > 1 && parts[parts.length - 1] === '') parts = parts.slice(0, -1);
    if (parts.length && parts.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    parsed.push(parts);
  }
  if (!parsed.length) return { rows: [], widths: [1] };
  const colCount = Math.max(1, ...parsed.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] ?? '');
  const widths = Array.from({ length: colCount }, () => 1 / colCount);
  if (parsed.length === 1) {
    return { rows: [{ cells: pad(parsed[0]!).map((t) => cell(t)) }], widths };
  }
  return {
    head: pad(parsed[0]!),
    rows: parsed.slice(1).map((r) => ({ cells: pad(r).map((t) => cell(t)) })),
    widths,
  };
}

function pidBlocks(study: Study, section: Section, orient: PageOrientation): Block[] {
  const studio = pidStudioOf(study.entries);
  const pages = pidPagesOf(studio, section);
  if (!pages.length) {
    return [
      txt(
        section.pidMarkedOnly && studio.documents.some((d) => !section.pidDocId || d.id === section.pidDocId)
          ? 'No P&ID page carries a visible mark or pin yet.'
          : section.pidDocId
          ? 'The selected P&ID drawing could not be found on the P&ID screen.'
          : 'No P&ID drawings are uploaded yet. Open P&ID to attach and highlight drawings.',
        { muted: true },
      ),
    ];
  }
  const nm = nodeLabels(study);
  const out: Block[] = [];
  let firstImg = true;
  for (const { doc, page: p } of pages) {
    const totalPages = Math.max(1, doc.pageCount || 1);
    if (!firstImg) out.push({ type: 'page', orientation: orient });
    firstImg = false;
    const highlightedNodes = [
      ...new Set(
        studio.markups
          .filter((m) => m.docId === doc.id && m.page === p && m.visible !== false && m.nodeId)
          .map((m) => nm.get(m.nodeId!) ?? m.nodeId!),
      ),
    ];
    const pageLabel = totalPages > 1 ? ` — Page ${p} of ${totalPages}` : '';
    const number = doc.drawingNumbers?.[p];
    const nodeSuffix = highlightedNodes.length ? `  |  Highlighted: ${highlightedNodes.join(', ')}` : '';
    out.push({
      type: 'image',
      key: pidImageKey(doc.id, p),
      caption: `${number ? `${number}  |  ` : ''}${doc.name}${pageLabel}${nodeSuffix}`,
      docName: doc.name,
      pageNum: p,
    });
  }
  return out;
}

export function blocksOf(entries: Entries, studyTitle: string, today: string): Block[] {
  const study = read(entries, studyTitle, today), blocks: Block[] = [];
  const rawKinds = rawSectionKinds(entries);
  const hasBody = study.report.sections.some(
    (s) => s.on && (s.kind === 'hazop' || s.kind === 'summary' || s.kind === 'cover' || (s.kind === 'lopa' && study.sheets.length > 0)),
  );
  const defaultOrient: PageOrientation = study.report.landscape ? 'landscape' : 'portrait';
  let currentOrient: PageOrientation = defaultOrient;
  const resolveOrient = (s: Section): PageOrientation =>
    s.orientation === 'portrait' || s.orientation === 'landscape' ? s.orientation : defaultOrient;

  const ensureOrientationAndBreak = (orient: PageOrientation, forceBreak: boolean) => {
    if (forceBreak || orient !== currentOrient || (blocks.length === 0 && orient !== defaultOrient)) {
      blocks.push({ type: 'page', orientation: orient });
      currentOrient = orient;
    }
  };

  for (const s of study.report.sections) {
    if (!s.on) continue;
    const orient = resolveOrient(s);
    const align = s.align && s.align !== 'left' ? s.align : undefined;
    if (s.kind === 'pagebreak') {
      blocks.push({ type: 'page', orientation: orient });
      currentOrient = orient;
      continue;
    }
    if (s.kind === 'cover') {
      ensureOrientationAndBreak(orient, blocks.length > 0);
      blocks.push(cover(study, s), { type: 'page' });
      continue;
    }
    if (s.kind === 'contents') {
      ensureOrientationAndBreak(orient, s.newPage && blocks.length > 0);
      blocks.push({ type: 'contents', title: fill(s.title, study.words) });
      continue;
    }
    if (s.kind === 'table') {
      const text = fill(s.text, study.words);
      const parsed = parseCustomTable(text);
      ensureOrientationAndBreak(orient, s.newPage && blocks.length > 0);
      blocks.push(hdg(1, fill(s.title, study.words), align));
      if (parsed.head || parsed.rows.length) blocks.push(tbl(parsed.widths, parsed.head, parsed.rows));
      else blocks.push(txt('Empty table — add rows separated by "|".', { muted: true }));
      continue;
    }
    if (s.kind === 'pid') {
      const text = fill(s.text, study.words);
      ensureOrientationAndBreak(orient, s.newPage && blocks.length > 0);
      blocks.push(hdg(1, fill(s.title, study.words), align));
      if (text) blocks.push(txt(text, align ? { align } : {}));
      blocks.push(...pidBlocks(study, s, orient));
      continue;
    }
    const text = fill(sectionWords(s, entries), study.words);
    if (s.kind === 'text' && !text) continue;
    const body = BODY[s.kind]?.(study, hasBody, rawKinds.has(s.kind), s) ?? [];
    if (DATA_DRIVEN_KINDS.has(s.kind) && !body.length && !text) continue;
    ensureOrientationAndBreak(orient, s.newPage && blocks.length > 0);
    blocks.push(hdg(1, fill(s.title, study.words), align));
    if (text) blocks.push(txt(text, align ? { align } : {}));
    blocks.push(...body);
  }
  return blocks;
}

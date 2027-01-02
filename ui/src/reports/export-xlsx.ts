// Pure offline OOXML (.xlsx) workbook generator using shared ooxml engine.
import { BARRIER_TYPE_LABELS, EFFECTIVENESS_LABELS, bowtiesOf, type BowtieDiagram } from '../worksheets/bowtie';
import { CHECKLISTS_ID, QUESTION_PRIORITY_LABELS, QUESTION_STATUS_LABELS, checklistsOf, type ChecklistQuestion, type ChecklistsData } from '../checklists/checklists';
import { ownText, setupOf as hazopOf, stageOf, type HazopSetup } from '../study/hazop';
import { asChance, causeOf, excelNumberFormat, formatNumber, frequencyWords, KEY, layerInput, notCounted, rowsOf, setupOf as lopaOf, shortAnswer, silFor, sumOf, times, type Looks, type LopaSetup } from '../study/lopa';
import { METHOD_CODE_LABELS, cellDisplayText, computeRpn, methodologiesOf, resolveRiskStage, type RiskAssessment } from '../worksheets/methodologies';
import { linkedItems, type Entries, type Entry, type ItemKind } from '../study/model';
import { buildXlsx, cellRef, computeColWidths, escXml, normHex, sanitizeSheetName, SS_NS, XML_DECL, type XlsxCell, type XlsxCellValue, type XlsxSheet } from '../study/ooxml';
import { DIRECTION_WORDS, changesIn, lifecycleWords, rowChanges, type Changes } from './report-changes';
import { isWorthListing, reviewCounts, type RowDelta } from './revalidation-diff';
import { columnText, lettered, read, reportColumns, studyCountLabel } from './report-content';
import { rankAt, ratingOf, textOn, type Matrix, type RiskLevel } from '../study/risk';
import { formatIndependenceJustification, unresolvedIndependenceWarnings } from '../study/tags';

export { sanitizeSheetName };

const xc = (v: XlsxCellValue, s: number): XlsxCell => ({ v, s });
const fontXml = (pt: number, hex: string, b: boolean) => `<font>${b ? '<b/>' : ''}<sz val="${pt}"/><color rgb="FF${hex.toUpperCase()}"/><name val="Calibri"/><family val="2"/></font>`;
const fillXml = (hex: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${hex.toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`;
const xfXml = (nf: number, f: number, fl: number, bd: number, h: string, v: string, w: boolean) =>
  `<xf numFmtId="${nf}" fontId="${f}" fillId="${fl}" borderId="${bd}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"${nf ? ' applyNumberFormat="1"' : ''}><alignment horizontal="${h}" vertical="${v}"${w ? ' wrapText="1"' : ''}/></xf>`;

const S = { plain: 0, text: 1, header: 2, label: 3, title: 4, section: 5, muted: 6, integer: 7, zebraText: 8, zebraInt: 9, small: 10, met: 11, short: 12, warn: 13 } as const;

/** Our own number format, for frequencies. Excel keeps the ids below 164 for itself. */
const SMALL = 164;

function createStyles(accentHex: string, looks: Looks) {
  const accent = normHex(accentHex, '0f6cbd'), ink = textOn(`#${accent}`).slice(1);
  const fonts = [fontXml(10, '18212d', false), fontXml(10, ink, true), fontXml(10, '18212d', true), fontXml(14, accent, true), fontXml(10, '5b6678', false), fontXml(10, '166534', true), fontXml(10, '991b1b', true), fontXml(10, '92400e', true)];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', fillXml(accent), fillXml('eef2f7'), fillXml('f8fafc'), fillXml('dcfce7'), fillXml('fee2e2'), fillXml('fef3c7')];
  const xfs = ([[0, 0, 0, 0, 'left', 'top', false], [0, 0, 0, 1, 'left', 'top', true], [0, 1, 2, 1, 'left', 'center', true], [0, 2, 3, 1, 'left', 'top', true], [0, 3, 0, 0, 'left', 'center', false], [0, 2, 3, 1, 'left', 'center', true], [0, 4, 0, 1, 'left', 'top', true], [1, 0, 0, 1, 'right', 'top', false], [0, 0, 4, 1, 'left', 'top', true], [1, 0, 4, 1, 'right', 'top', false], [SMALL, 0, 0, 1, 'right', 'top', false], [0, 5, 5, 1, 'left', 'top', true], [0, 6, 6, 1, 'left', 'top', true], [0, 7, 7, 1, 'left', 'top', true]] as const).map(([nf, f, fl, bd, h, v, w]) => xfXml(nf, f, fl, bd, h, v, w));
  const riskMap = new Map<string, number>();
  return {
    riskStyle(rawColor: string): number {
      const hex = normHex(rawColor, 'fed7aa'), hit = riskMap.get(hex);
      if (hit !== undefined) return hit;
      const id = xfs.push(xfXml(0, fonts.push(fontXml(10, textOn(`#${hex}`).slice(1), true)) - 1, fills.push(fillXml(hex)) - 1, 1, 'left', 'center', true)) - 1;
      riskMap.set(hex, id);
      return id;
    },
    toXml: () =>
      `${XML_DECL}<styleSheet xmlns="${SS_NS}"><numFmts count="1"><numFmt numFmtId="${SMALL}" formatCode="${escXml(excelNumberFormat(looks))}"/></numFmts><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFC9D3DF"/></left><right style="thin"><color rgb="FFC9D3DF"/></right><top style="thin"><color rgb="FFC9D3DF"/></top><bottom style="thin"><color rgb="FFC9D3DF"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`,
  };
}

type Study = ReturnType<typeof read>;
type Styles = ReturnType<typeof createStyles>;

function riskCell(matrix: Matrix, scenario: Entry, stageId: string, styles: Styles, fb: number): XlsxCell {
  const r = ratingOf(matrix, scenario, stageId), { worst, likelihood } = r;
  if (!worst || !likelihood) return xc('', fb);
  if (matrix.categories.length < 2) return xc(`${worst.severity.code}${likelihood.code} ${worst.risk.name}`, styles.riskStyle(worst.risk.color));
  return xc(matrix.categories.flatMap((c) => { const s = r.severities[c.id], rk = s && rankAt(matrix, likelihood.id, s.id); return rk ? [`${c.name}: ${s.code}${likelihood.code} ${rk.name}`] : []; }).join('\n'), styles.riskStyle(worst.risk.color));
}

function worstRisk(matrix: Matrix, rankIdx: Map<string, number>, entries: Entries, scenarios: string[], stageId: string): RiskLevel | undefined {
  if (!stageId) return undefined;
  let best: RiskLevel | undefined, bestIdx = -1;
  for (const id of scenarios) { const c = entries.get(id), rk = c ? ratingOf(matrix, c, stageId).worst?.risk : undefined; if (rk && (rankIdx.get(rk.id) ?? -1) > bestIdx) { bestIdx = rankIdx.get(rk.id)!; best = rk; } }
  return best;
}

const fmtNum = (v: number | null, s: LopaSetup): XlsxCellValue => (v === null || !Number.isFinite(v) ? '' : s.numbers === 'factor' ? frequencyWords(v, s) : v);
const headRow = (cols: string[]) => cols.map((h) => xc(h, S.header));

function buildSummarySheet(name: string, study: Study, styles: Styles): XlsxSheet {
  const { matrix, nodes, items, words, report, sheets, scenarios, causeCount } = study;
  let devs = 0, sg = 0, rec = 0;
  for (const n of nodes) devs += n.deviations.length;
  for (const i of items.values()) if (i.ref.startsWith('S')) sg++; else if (i.ref.startsWith('R')) rec++;
  const lastCol = Math.max(1, Math.max(2, matrix.stages.length + 1) - 1);
  const rows: XlsxCell[][] = [[xc(words.title || 'HAZOP / LOPA Study', S.title)]], merges = [`A1:${cellRef(lastCol, 1)}`];
  if (words.subtitle) { rows.push([xc(words.subtitle, S.muted)]); merges.push(`A2:${cellRef(lastCol, 2)}`); }
  const summaryRowNum = rows.length + 1;
  rows.push([xc(studyCountLabel(study), S.muted)]);
  merges.push(`A${summaryRowNum}:${cellRef(lastCol, summaryRowNum)}`);
  rows.push([]);

  const details = ([['Client', words.client], ['Site or unit', words.site], ['Project number', words.project], ['Revision', words.revision], ['Date', words.date], ['Facilitator', words.facilitator], ['Scribe', words.scribe], ['Team', words.team], ['Exported by', 'Hazwright']] as [string, string | undefined][]).filter((d): d is [string, string] => Boolean(d[1]));
  if (details.length) rows.push(headRow(['Study details', 'Value']), ...details.map(([k, v]) => [xc(k, S.label), xc(v, S.text)]), []);

  const counts: [string, number][] = [['Nodes', nodes.length], ['Deviations', devs], ['Causes', causeCount], ['Consequences', scenarios.length], ['Safeguards', sg], ['Recommendations', rec], ['LOPA sheets', sheets.length]];
  if (sheets.length) {
    let met = 0, check = 0, short = 0, inc = 0;
    for (const s of sheets) if (s.verdict.state === 'met') met++; else if (s.verdict.state === 'check') check++; else if (s.verdict.state === 'short') short++; else inc++;
    counts.push(['LOPA sheets meeting target', met], ['LOPA sheets with gap', short], ['LOPA sheets incomplete', inc]);
    if (check > 0) counts.push(['LOPA sheets needing independence check', check]);
  }
  rows.push(headRow(['In this study', 'Count']), ...counts.map(([k, c]) => [xc(k, S.label), xc(c, S.integer)]), []);

  if (matrix.stages.length) {
    rows.push(headRow(['Consequences by risk rank', ...matrix.stages.map((s) => s.name)]));
    const stCounts = matrix.stages.map((st) => {
      const m = new Map<string, number>(); let un = 0;
      for (const sc of scenarios) { const id = ratingOf(matrix, sc, st.id).worst?.risk.id; if (id) m.set(id, (m.get(id) ?? 0) + 1); else un++; }
      return { m, un };
    });
    for (let i = matrix.risks.length - 1; i >= 0; i--) {
      const rk = matrix.risks[i]!;
      rows.push([xc(rk.name, styles.riskStyle(rk.color)), ...stCounts.map(({ m }) => xc(m.get(rk.id) ?? 0, S.integer))]);
    }
    rows.push([xc('Not rated', S.label), ...stCounts.map(({ un }) => xc(un, S.integer))]);
  }
  return { name, rows, colWidths: computeColWidths(rows, [28, 22, ...matrix.stages.slice(1).map(() => 18)], 56), merges, landscape: report.landscape, paper: report.paper, selected: true };
}

function buildActionSheet(name: string, study: Study, entries: Entries, hazop: HazopSetup, scenarioNode: Map<string, Entry>, lopaByScenario: Map<string, string[]>, rankIdx: Map<string, number>, styles: Styles): XlsxSheet {
  const { matrix, refs, items, report } = study, nodeFields = hazop.nodeFields.filter((f) => !f.hidden);
  const recs = [...items.values()].filter((i) => i.ref.startsWith('R')), extraSet = new Set<string>();
  let hasNotes = false;
  for (const { item } of recs) {
    if (item.detail.trim()) hasNotes = true;
    for (const k of Object.keys(item.values)) if (!k.startsWith('risk.') && !k.startsWith('lopa.')) extraSet.add(k);
  }
  const extraKeys = [...extraSet].sort(), colNames = new Map(hazop.columns.map((c) => [`col.${c.id}`, c.name]));
  const stHeaders = matrix.stages.length ? matrix.stages.map((s) => `Worst ${s.name}`) : ['Worst Before Risk', 'Worst After Risk'];
  const rows: XlsxCell[][] = [headRow(['Ref', 'Recommendation', 'Linked Cause Refs', 'Cause Count', 'Nodes', ...nodeFields.map((f) => f.name), ...stHeaders, 'LOPA Gap Status', ...(hasNotes ? ['Notes'] : []), ...extraKeys.map((k) => colNames.get(k) ?? (k.startsWith('col.') ? k.slice(4) : k))])];

  recs.forEach(({ ref, item, causes }, idx) => {
    const z = idx % 2 === 1, bt = z ? S.zebraText : S.text, bi = z ? S.zebraInt : S.integer;
    const cRefs: string[] = [], lNodes: Entry[] = [], seen = new Set<string>(), lSet = new Set<string>();
    for (const cid of causes) {
      const r = refs.get(cid); if (r) cRefs.push(r);
      const nd = scenarioNode.get(cid); if (nd && !seen.has(nd.id)) { seen.add(nd.id); lNodes.push(nd); }
      const ln = lopaByScenario.get(cid); if (ln) for (const n of ln) lSet.add(n);
    }
    const stCells = matrix.stages.length ? matrix.stages.map((st) => { const w = worstRisk(matrix, rankIdx, entries, causes, st.id); return w ? xc(w.name, styles.riskStyle(w.color)) : xc('', bt); }) : [xc('', bt), xc('', bt)];
    const lNotes = [...lSet], ls = lNotes.some((n) => n.includes('Short by')) ? S.short : lNotes.some((n) => n.includes('Check independence')) ? S.warn : lNotes.length > 0 && lNotes.every((n) => n.includes('Target met')) ? S.met : bt;
    rows.push([
      xc(ref, z ? S.zebraText : S.label), xc(item.text, bt), xc(cRefs.join(', '), bt), xc(causes.length, bi),
      xc(lNodes.map((n) => n.text).filter(Boolean).join('; '), bt),
      ...nodeFields.map((f) => xc([...new Set(lNodes.map((n) => ownText(f, n)).filter(Boolean))].join('; '), bt)),
      ...stCells, xc(lNotes.join('\n'), ls), ...(hasNotes ? [xc(item.detail, bt)] : []),
      ...extraKeys.map((k) => xc(item.values[k] ?? '', bt)),
    ]);
  });
  return { name, rows, colWidths: computeColWidths(rows, [8, 40, 18, 12, 22, ...nodeFields.map(() => 14), ...stHeaders.map(() => 16), 22, ...(hasNotes ? [28] : []), ...extraKeys.map(() => 14)], 60), freezeHeader: true, autoFilter: true, landscape: report.landscape, paper: report.paper };
}

function buildHazopSheet(name: string, study: Study, entries: Entries, hazop: HazopSetup, styles: Styles): XlsxSheet {
  const { index, matrix, nodes, items, report, causeSide } = study;
  const cols = reportColumns(entries).filter((c) => !report.leftOutColumns.includes(c.id)), nodeFields = hazop.nodeFields.filter((f) => !f.hidden);
  const hasIntent = nodes.some(({ node }) => Boolean(node.detail.trim())) && !nodeFields.some((f) => f.name.trim().toLowerCase() === 'design intent');
  const nodeCols = [...(hasIntent ? ['Design intent'] : []), ...nodeFields.map((f) => f.name)];
  const rows: XlsxCell[][] = [headRow(['Node', ...nodeCols, 'Deviation', 'No.', ...cols.map((c) => c.name)])];
  const merges: string[] = [];
  const noColIdx = 1 + nodeCols.length + 1;
  const mergedColIndices = [noColIdx];
  cols.forEach((col, ci) => {
    if (col.id === 'cause' || causeSide.has(col.id)) mergedColIndices.push(noColIdx + 1 + ci);
  });
  const itemLines = (sid: string, k: ItemKind) => linkedItems(entries, index, sid, k).map(({ item }) => `${items.get(item.id)?.ref ?? ''}  ${item.text}`.trim()).join('\n');
  let rIdx = 0;
  for (const { node, number, deviations } of nodes) {
    const nLbl = `${number}. ${node.text}`, nfVals = [...(hasIntent ? [node.detail] : []), ...nodeFields.map((f) => ownText(f, node))];
    for (const { deviation, number: devNum, causes } of deviations) {
      const devLbl = `${number}.${devNum} ${deviation.text}`;
      if (!causes.length) {
        if (!report.emptyDeviations) continue;
        const b = rIdx++ % 2 === 1 ? S.zebraText : S.muted;
        rows.push([xc(nLbl, b), ...nfVals.map((v) => xc(v, b)), xc(devLbl, b), xc('', b), ...cols.map((c) => xc(c.id === 'cause' ? '(no causes recorded)' : '', b))]);
        continue;
      }
      for (const causeRow of causes) {
        const b = rIdx++ % 2 === 1 ? S.zebraText : S.text;
        const n = causeRow.subs.length;
        const startRow = rows.length + 1;
        if (n > 1) {
          const endRow = startRow + n - 1;
          for (const colIdx of mergedColIndices) merges.push(`${cellRef(colIdx, startRow)}:${cellRef(colIdx, endRow)}`);
        }
        causeRow.subs.forEach((sub, k) => {
          const isFirst = k === 0;
          const cCells = cols.map((col) => {
            if (col.type === 'risk') return riskCell(matrix, sub.scenario, stageOf(col), styles, b);
            if (col.id === 'cause') return xc(isFirst ? causeRow.text : '', b);
            if (col.id === 'consequence') return xc(lettered(sub.letter, sub.scenario.detail), b);
            if (col.id === 'safeguards') return xc(itemLines(sub.scenario.id, 'safeguard'), b);
            if (col.id === 'recommendations') return xc(itemLines(sub.scenario.id, 'recommendation'), b);
            if (causeSide.has(col.id)) return xc(isFirst ? columnText(col, causeRow.cause, sub.scenario, causeSide) : '', b);
            return xc(columnText(col, causeRow.cause, sub.scenario, causeSide), b);
          });
          rows.push([xc(nLbl, b), ...nfVals.map((v) => xc(v, b)), xc(devLbl, b), xc(isFirst ? causeRow.ref : '', b), ...cCells]);
        });
      }
    }
  }
  return { name, rows, colWidths: computeColWidths(rows, [20, ...(hasIntent ? [26] : []), ...nodeFields.map(() => 14), 20, 10, ...cols.map((c) => (c.width === 'wide' ? 32 : c.width === 'narrow' ? 14 : 24))], 56), merges, freezeHeader: true, autoFilter: true, landscape: report.landscape, paper: report.paper };
}

function buildLopaSheet(name: string, study: Study, entries: Entries): XlsxSheet {
  const { index, matrix, refs, report, sheets } = study, setup = lopaOf(entries), factor = setup.numbers === 'factor', extra = setup.columns.filter((c) => !c.hidden);
  const sevMap = new Map(matrix.severities.map((s) => [s.id, s])), u = factor ? ' (1 in N yr)' : ' (/yr)';
  const rows: XlsxCell[][] = [headRow(['Sheet #', 'Title', 'Linked Cause Ref', 'Consequence', 'Severity', 'Initiating Event', `Frequency${u}`, `Target${u}`, 'Counted Layers', 'Modifiers', `Mitigated Frequency${u}`, 'Verdict / Gap', 'SIL Band', 'Warnings', ...extra.map((c) => c.name)])];
  sheets.forEach(({ sheet, input, verdict, independenceWarnings }, i) => {
    const z = i % 2 === 1, bt = z ? S.zebraText : S.text, bi = z ? S.zebraInt : S.integer, ns = factor ? bt : S.small;
    const from = causeOf(entries, sheet), sev = sevMap.get(sheet.values[KEY.severity] ?? ''), sum = sumOf(input, setup);
    const layers = rowsOf(index, sheet.id, 'layer').map((l) => { const g = layerInput(l, setup); if (notCounted(g, setup)) return ''; const pfd = asChance(g.pfd); return pfd === null ? l.text : `${l.text} (${factor ? `RRF ${times(1 / pfd)}` : `PFD ${formatNumber(pfd, setup.looks)}`})`; }).filter(Boolean).join('\n');
    const mods = setup.showModifiers ? rowsOf(index, sheet.id, 'modifier').map((m) => { const raw = m.values[KEY.chance] ?? '', ch = asChance(raw); return ch === null ? (raw ? `${m.text} (${raw})` : m.text) : `${m.text} (${factor ? `RRF ${times(1 / ch)}` : formatNumber(ch, setup.looks)})`; }).join('\n') : '';
    const vt =
      verdict.state === 'met'
        ? 'Target met'
        : verdict.state === 'check'
          ? 'Check independence'
          : verdict.state === 'short'
            ? `Short by ${times(verdict.factor)}`
            : `Not finished: ${verdict.reason}`;
    const openTagWarnings = unresolvedIndependenceWarnings(independenceWarnings);
    const tagNotes = independenceWarnings.map((w) =>
      w.resolved ? `Independence justified (${w.tagOrFamily}): ${formatIndependenceJustification(w)}` : w.message,
    );
    const allWarnings = [...(verdict.state === 'incomplete' ? [] : verdict.warnings), ...tagNotes];
    const vStyle = verdict.state === 'met' ? S.met : verdict.state === 'check' ? S.warn : verdict.state === 'short' ? S.short : S.muted;
    rows.push([
      xc(i + 1, bi), xc(sheet.text, bt), xc(from?.cause ? (refs.get(from.cause.id) ?? '') : '', bt), xc(sheet.detail, bt),
      xc(sev ? `${sev.code} ${sev.name}` : '', bt), xc(sheet.values[KEY.event] ?? '', bt),
      xc(fmtNum(sum.frequency, setup), ns), xc(fmtNum(input.target, setup), ns), xc(layers, bt), xc(mods, bt),
      xc(fmtNum(verdict.state === 'incomplete' ? null : verdict.mitigated, setup), ns),
      xc(vt, vStyle),
      xc(verdict.state === 'short' ? silFor(verdict.factor) : '', verdict.state === 'short' ? S.short : bt),
      xc(allWarnings.join('\n'), openTagWarnings.length > 0 ? S.short : bt), ...extra.map((c) => xc(ownText(c, sheet), bt)),
    ]);
  });
  return { name, rows, colWidths: computeColWidths(rows, [9, 24, 15, 28, 16, 22, 18, 18, 30, 24, 22, 22, 16, 24, ...extra.map(() => 18)], 56), freezeHeader: true, autoFilter: true, landscape: report.landscape, paper: report.paper };
}

function buildSafeguardsSheet(name: string, study: Study, causeNode: Map<string, Entry>): XlsxSheet {
  const { refs, items, report } = study, rows: XlsxCell[][] = [headRow(['Ref', 'Safeguard', 'Cause Count', 'Linked Cause Refs', 'Nodes'])];
  [...items.values()].filter((i) => i.ref.startsWith('S')).forEach(({ ref, item, causes }, idx) => {
    const z = idx % 2 === 1, bt = z ? S.zebraText : S.text, cRefs: string[] = [], nSet = new Set<string>();
    for (const id of causes) { const r = refs.get(id); if (r) cRefs.push(r); const nt = causeNode.get(id)?.text; if (nt) nSet.add(nt); }
    rows.push([xc(ref, z ? S.zebraText : S.label), xc(item.text, bt), xc(causes.length, z ? S.zebraInt : S.integer), xc(cRefs.join(', '), bt), xc([...nSet].join('; '), bt)]);
  });
  return { name, rows, colWidths: computeColWidths(rows, [8, 42, 12, 22, 26], 60), freezeHeader: true, autoFilter: true, landscape: report.landscape, paper: report.paper };
}

/** The counts, then one line for each change, so that it can be filtered and sorted. */
function buildChangesSheet(name: string, { diff, label, date }: Changes, study: Study, styles: Styles): XlsxSheet {
  const s = diff.summary, review = diff.review;
  const rows: XlsxCell[][] = [
    [xc(`Changes since ${label}${date ? `, ${date}` : ''}`, S.title)], [],
    headRow(['What changed', 'Added', 'Removed', 'Changed', 'Unchanged']),
    ...([['Nodes', s.nodesAdded, s.nodesRemoved, s.nodesModified, s.nodesUnchanged], ['Rows', s.rowsAdded, s.rowsRemoved, s.rowsModified, s.rowsUnchanged], ['Safeguards on rows', s.safeguardsAdded, s.safeguardsRemoved, s.safeguardsModified, s.safeguardsUnchanged], ['Recommendations', s.recommendationsAdded, s.recommendationsRemoved, s.recommendationsModified, s.recommendationsUnchanged]] as [string, ...number[]][]).map(([k, ...n]) => [xc(k, S.label), ...n.map((v) => xc(v, S.integer))]),
    [],
  ];
  if (review) {
    const { counts, blank } = reviewCounts(diff.rows, review.choices);
    rows.push(headRow([`Marked in ${review.column}`, 'Rows']), ...review.choices.map((c, i) => [xc(c.name, S.label), xc(counts[i]!, S.integer)]), [xc('Not marked', S.label), xc(blank, S.integer)], []);
  }
  rows.push(headRow(['Node', 'Deviation', 'No.', 'Cause', 'Consequence', 'Change', 'Before', 'Now', ...(review ? [review.column, 'Review note'] : [])]));
  const line = (r: RowDelta | undefined, place: string[], change: string, before: XlsxCell, now: XlsxCell) =>
    rows.push([...place.map((v) => xc(v, S.text)), xc(change, S.text), before, now, ...(review ? [xc(r?.review?.name ?? '', S.text), xc(r?.reviewNote ?? '', S.text)] : [])]);
  const guards = new Map<string, typeof diff.safeguards>();
  for (const g of diff.safeguards) { const l = guards.get(g.rowId); if (l) l.push(g); else guards.set(g.rowId, [g]); }
  const ratings = new Map<string, typeof diff.riskChanges>();
  for (const r of diff.riskChanges) { const l = ratings.get(r.causeId); if (l) l.push(r); else ratings.set(r.causeId, [r]); }
  for (const n of diff.nodes) {
    if (n.status === 'added' || n.status === 'removed') line(undefined, [n.displayName, '', '', '', ''], n.status === 'added' ? 'New node' : 'Node removed', xc('', S.text), xc('', S.text));
    for (const f of n.fieldChanges) line(undefined, [n.displayName, '', '', '', ''], f.field, xc(f.before, S.text), xc(f.after, S.text));
  }
  for (const r of diff.rows) {
    if (!isWorthListing(r)) continue;
    const gone = r.status === 'removed';
    const place = [r.nodeName, r.deviationName, (gone ? r.baselineRef : r.currentRef) ?? '', (gone ? r.baselineCause : r.currentCause) ?? '', (gone ? r.baselineConsequence : r.currentConsequence) ?? ''];
    if (r.status === 'added') line(r, place, 'New row', xc('', S.text), xc('', S.text));
    else if (gone) line(r, place, 'Row removed', xc('', S.text), xc('', S.text));
    else {
      const changes = rowChanges(r, guards.get(r.currentId!) ?? []), rated = ratings.get(r.currentId!) ?? [];
      for (const c of changes) line(r, place, c.field, xc(c.before, S.text), xc(c.after, S.text));
      for (const c of rated) line(r, place, `${c.stageName}: ${DIRECTION_WORDS[c.direction].toLowerCase()}`, xc(c.beforeRating, c.beforeColor ? styles.riskStyle(c.beforeColor) : S.text), xc(c.afterRating, c.afterColor ? styles.riskStyle(c.afterColor) : S.text));
      if (!changes.length && !rated.length) line(r, place, 'Marked by the team', xc('', S.text), xc('', S.text));
    }
  }
  for (const r of diff.recommendations) line(undefined, [r.nodeNames.join('; '), '', r.refs.join(', '), '', ''], `Recommendation: ${lifecycleWords(r).toLowerCase()}`, xc(r.baselineText ?? (r.currentId ? r.baselineStatus : r.text), S.text), xc(r.currentId ? `${r.text} (${r.currentStatus})` : '', S.text));
  return { name, rows, colWidths: computeColWidths(rows.slice(2), [28, 18, 12, 32, 32, 22, 32, 32, ...(review ? [16, 28] : [])], 56), landscape: study.report.landscape, paper: study.report.paper };
}

function fmtChecklistAns(q: ChecklistQuestion): string {
  const r = q.answer.trim(), l = r.toLowerCase();
  if (q.type === 'yes-no-na' && (l === 'yes' || l === 'no' || l === 'na' || l === 'n/a')) return l === 'yes' ? 'Yes' : l === 'no' ? 'No' : 'N/A';
  if (q.type === 'pass-fail' && (l === 'pass' || l === 'fail' || l === 'na' || l === 'n/a')) return l === 'pass' ? 'Pass' : l === 'fail' ? 'Fail' : 'N/A';
  return r;
}

function buildChecklistsSheet(name: string, checklists: ChecklistsData['checklists'], study: Study): XlsxSheet {
  const rows: XlsxCell[][] = [headRow(['Checklist', 'Standard', 'Section', 'Question', 'Answer', 'Status', 'Evidence', 'Notes', 'Priority', 'Recommendation'])];
  let idx = 0;
  for (const cl of checklists) {
    if (!cl.questions.length) {
      const bt = idx++ % 2 === 1 ? S.zebraText : S.text;
      rows.push([xc(cl.title, bt), xc(cl.standard, bt), xc('', bt), xc('(no questions recorded)', S.muted), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt)]);
      continue;
    }
    for (const q of cl.questions) {
      const bt = idx++ % 2 === 1 ? S.zebraText : S.text;
      const stStyle = q.status === 'compliant' ? S.met : q.status === 'gap' ? S.short : S.muted;
      rows.push([
        xc(cl.title, bt), xc(cl.standard, bt), xc(q.section, bt), xc(q.prompt, bt), xc(fmtChecklistAns(q), bt),
        xc(QUESTION_STATUS_LABELS[q.status], stStyle), xc(q.evidence, bt), xc(q.notes, bt),
        xc(q.priority ? QUESTION_PRIORITY_LABELS[q.priority] : '', bt), xc(q.recommendationText ?? '', bt),
      ]);
    }
  }
  return { name, rows, colWidths: computeColWidths(rows, [24, 18, 18, 36, 12, 14, 24, 24, 12, 28], 56), freezeHeader: true, autoFilter: true, landscape: study.report.landscape, paper: study.report.paper };
}

function buildBowtiesSheet(name: string, diagrams: BowtieDiagram[], study: Study, styles: Styles): XlsxSheet {
  const rows: XlsxCell[][] = [headRow(['Bowtie', 'Hazard', 'Top Event', 'Side', 'Threat / Consequence', 'Freq / Severity', 'Barrier', 'Barrier Type', 'Effectiveness', 'Owner', 'PFD', 'Degradation Factors & Controls'])];
  let idx = 0;
  for (const d of diagrams) {
    const btName = d.name || 'Untitled Bowtie';
    const haz = d.hazard.title || 'Process Hazard';
    const top = d.topEvent.title || 'Top Event';
    const addSide = (side: 'Threat' | 'Consequence', items: { title: string; meta: string; riskColor?: string; barriers: BowtieDiagram['threats'][number]['barriers'] }[]) => {
      for (const it of items) {
        if (!it.barriers.length) {
          const bt = idx++ % 2 === 1 ? S.zebraText : S.text;
          rows.push([
            xc(btName, bt), xc(haz, bt), xc(top, bt), xc(side, bt), xc(it.title, bt),
            xc(it.meta, it.riskColor && it.meta ? styles.riskStyle(it.riskColor) : bt),
            xc('(none)', S.muted), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt),
          ]);
          continue;
        }
        for (const b of it.barriers) {
          const bt = idx++ % 2 === 1 ? S.zebraText : S.text;
          const deg = b.degradationFactors.map((df) => (df.controls.length ? `${df.factor} (Controls: ${df.controls.join('; ')})` : df.factor)).join('\n');
          rows.push([
            xc(btName, bt), xc(haz, bt), xc(top, bt), xc(side, bt), xc(it.title, bt),
            xc(it.meta, it.riskColor && it.meta ? styles.riskStyle(it.riskColor) : bt),
            xc(b.title || 'Barrier', bt), xc(BARRIER_TYPE_LABELS[b.barrierType], bt), xc(EFFECTIVENESS_LABELS[b.effectiveness], bt),
            xc(b.owner, bt), xc(b.pfd ?? '', bt), xc(deg, bt),
          ]);
        }
      }
    };
    addSide('Threat', d.threats.map((t) => ({ title: t.title, meta: t.frequency ?? '', barriers: t.barriers })));
    addSide('Consequence', d.consequences.map((c) => ({ title: c.title, meta: c.severity ?? '', riskColor: c.riskColor, barriers: c.barriers })));
    if (!d.threats.length && !d.consequences.length) {
      const bt = idx++ % 2 === 1 ? S.zebraText : S.text;
      rows.push([xc(btName, bt), xc(haz, bt), xc(top, bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt), xc('', bt)]);
    }
  }
  return { name, rows, colWidths: computeColWidths(rows, [24, 24, 24, 14, 26, 14, 26, 16, 14, 16, 12, 34], 56), freezeHeader: true, autoFilter: true, landscape: study.report.landscape, paper: study.report.paper };
}

function buildMethodologySheet(name: string, a: RiskAssessment, study: Study, styles: Styles): XlsxSheet {
  const { matrix, report } = study, cols = a.schema.columns;
  const rows: XlsxCell[][] = [headRow(['Assessment', 'Method', 'Group', ...cols.map((c) => c.name)])];
  const methodLabel = METHOD_CODE_LABELS[a.schema.code] ?? a.schema.code;
  let idx = 0;
  for (const g of a.groups) {
    if (!g.rows.length) {
      const bt = idx++ % 2 === 1 ? S.zebraText : S.text;
      rows.push([xc(a.title, bt), xc(methodLabel, bt), xc(g.name, bt), ...cols.map(() => xc('', bt))]);
      continue;
    }
    for (const row of g.rows) {
      const bt = idx++ % 2 === 1 ? S.zebraText : S.text;
      const cells = cols.map((col): XlsxCell => {
        if (col.type === 'risk') {
          const r = ratingOf(matrix, { values: row.riskValues }, resolveRiskStage(matrix, col).id), { worst, likelihood } = r;
          if (!worst || !likelihood) return xc('', bt);
          const t = matrix.categories.length < 2 ? `${worst.severity.code}${likelihood.code} ${worst.risk.name}` : matrix.categories.flatMap((c) => { const s = r.severities[c.id], rk = s && rankAt(matrix, likelihood.id, s.id); return rk ? [`${c.name}: ${s.code}${likelihood.code} ${rk.name}`] : []; }).join('\n');
          return xc(t, styles.riskStyle(worst.risk.color));
        }
        if (col.type === 'rpn') {
          const rpn = computeRpn(a.schema, row);
          return rpn === null ? xc('', bt) : xc(rpn, S.integer);
        }
        return xc(cellDisplayText(a.schema, col, row, matrix), bt);
      });
      rows.push([xc(a.title, bt), xc(methodLabel, bt), xc(g.name, bt), ...cells]);
    }
  }
  return { name, rows, colWidths: computeColWidths(rows, [24, 16, 20, ...cols.map((c) => (c.width === 'wide' ? 32 : c.width === 'narrow' ? 14 : 22))], 56), freezeHeader: true, autoFilter: true, landscape: report.landscape, paper: report.paper };
}

export function makeWorkbook(entries: Entries, studyTitle: string, today: string): Uint8Array {
  const study = read(entries, studyTitle, today), hazop = hazopOf(entries), styles = createStyles(study.report.accent, lopaOf(entries).looks);
  const used = new Set<string>(), nm = (l: string) => sanitizeSheetName(l, used), scenarioNode = new Map<string, Entry>();
  for (const { node, deviations } of study.nodes) {
    for (const { causes } of deviations) {
      for (const { cause, subs } of causes) {
        scenarioNode.set(cause.id, node);
        for (const { scenario } of subs) scenarioNode.set(scenario.id, node);
      }
    }
  }
  const lopaByScenario = new Map<string, string[]>();
  study.sheets.forEach(({ sheet, verdict }, i) => { const f = sheet.values[KEY.from] ?? ''; if (!f) return; let l = lopaByScenario.get(f); if (!l) lopaByScenario.set(f, (l = [])); l.push(`LOPA ${i + 1}: ${shortAnswer(verdict)}`); });
  const rankIdx = new Map(study.matrix.risks.map((r, i) => [r.id, i]));
  const sheets: XlsxSheet[] = [
    buildSummarySheet(nm('Summary'), study, styles),
    buildActionSheet(nm('Action Register'), study, entries, hazop, scenarioNode, lopaByScenario, rankIdx, styles),
    buildHazopSheet(nm('HAZOP'), study, entries, hazop, styles),
    buildLopaSheet(nm('LOPA'), study, entries),
    buildSafeguardsSheet(nm('Safeguards'), study, scenarioNode),
  ];
  const changes = study.report.sections.some((x) => x.kind === 'changes' && !x.on) ? null : changesIn(study);
  if (changes) sheets.push(buildChangesSheet(nm('Changes'), changes, study, styles));
  if (entries.has(CHECKLISTS_ID)) {
    const { checklists } = checklistsOf(entries);
    if (checklists.length) sheets.push(buildChecklistsSheet(nm('Checklists'), checklists, study));
  }
  const { diagrams } = bowtiesOf(entries);
  if (diagrams.length) sheets.push(buildBowtiesSheet(nm('Bowties'), diagrams, study, styles));
  const { assessments } = methodologiesOf(entries);
  for (const a of assessments) {
    sheets.push(buildMethodologySheet(nm(a.title || METHOD_CODE_LABELS[a.schema.code] || 'Methodology'), a, study, styles));
  }
  return buildXlsx(sheets, styles.toXml(), study.words.title || studyTitle);
}

// Self-Contained Interactive HTML Client Report generator.
// Produces a single offline .html file with 100% inline CSS and vanilla JS
// (zero external CDN, font, image, or script requests) and strict HTML escaping.
import { readTrackingField } from './action-sync';
import { ownText } from './hazop';
import {
  asChance,
  causeOf,
  frequencyWords,
  KEY,
  layerInput,
  notCounted,
  rowsOf,
  scientific,
  setupOf as lopaOf,
  shortAnswer,
  silFor,
  sumOf,
  times,
  type LopaSetup,
} from './lopa';
import { linkedItems, type Entries, type ItemKind } from './model';
import { read, reportColumns } from './report-content';
import { rankAt, ratingOf, textOn, type Matrix, type RiskLevel } from './risk';

export type SceAppendixRow = Record<string, string | undefined>;
export type MocAppendixRow = Record<string, string | undefined>;
export type ExtraAppendix = { title: string; content: string };

export type InteractiveHtmlExtras = {
  attendanceMarkdown?: string;
  parkingLotMarkdown?: string;
  sceRows?: SceAppendixRow[];
  mocRows?: MocAppendixRow[];
  extraAppendices?: ExtraAppendix[];
};

const CLOSED_STATUSES = new Set(['closed', 'complete', 'completed', 'done', 'cancelled', 'canceled']);

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function normalizeHex(raw: string | undefined, fallback = '#0f6cbd'): string {
  const trimmed = (raw ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(trimmed)) return `#${trimmed.toLowerCase()}`;
  if (/^[0-9a-f]{3}$/i.test(trimmed)) {
    return `#${trimmed
      .toLowerCase()
      .split('')
      .map((c) => c + c)
      .join('')}`;
  }
  return fallback;
}

/**
 * Safely renders a small subset of Markdown (headings, tables, bullet lists, paragraphs,
 * inline **bold** and `code`) after HTML-escaping all text first so no raw HTML can execute.
 */
function renderSafeMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  const formatInline = (text: string): string =>
    escapeHtml(text)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Markdown table: header row + separator row
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]!)
    ) {
      const splitRow = (rawRow: string) =>
        rawRow
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitRow(trimmed);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        bodyRows.push(splitRow(lines[i]!));
        i += 1;
      }
      out.push(
        `<div class="table-wrap"><table class="data-table"><thead><tr>${headers
          .map((h) => `<th>${formatInline(h)}</th>`)
          .join('')}</tr></thead><tbody>${bodyRows
          .map(
            (r) =>
              `<tr>${headers.map((_, idx) => `<td>${formatInline(r[idx] ?? '')}</td>`).join('')}</tr>`,
          )
          .join('')}</tbody></table></div>`,
      );
      continue;
    }

    // Headings
    const hMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (hMatch) {
      const level = Math.min(4, Math.max(2, hMatch[1]!.length + 1));
      out.push(`<h${level} class="md-heading">${formatInline(hMatch[2]!)}</h${level}>`);
      i += 1;
      continue;
    }

    // Bullet list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i]!.trim())) {
        items.push(`<li>${formatInline(lines[i]!.trim().replace(/^[-*+]\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ul class="md-list">${items.join('')}</ul>`);
      continue;
    }

    // Paragraph
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !/^#{1,4}\s+/.test(lines[i]!.trim()) &&
      !/^[-*+]\s+/.test(lines[i]!.trim())
    ) {
      para.push(formatInline(lines[i]!.trim()));
      i += 1;
    }
    out.push(`<p class="md-para">${para.join('<br/>')}</p>`);
  }

  return out.join('\n');
}

function renderObjectTable(rows: Record<string, string | undefined>[], preferredKeys: string[]): string {
  if (!rows.length) return '<p class="muted">No records included.</p>';
  const keySet = new Set<string>();
  for (const k of preferredKeys) {
    if (rows.some((r) => (r[k] ?? '').trim().length > 0)) keySet.add(k);
  }
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if ((v ?? '').trim().length > 0) keySet.add(k);
    }
  }
  const keys = [...keySet];
  if (!keys.length) return '<p class="muted">No records included.</p>';

  const labelOf = (key: string) =>
    key
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/^./, (c) => c.toUpperCase());

  return (
    `<div class="table-wrap"><table class="data-table"><thead><tr>` +
    keys.map((k) => `<th>${escapeHtml(labelOf(k))}</th>`).join('') +
    `</tr></thead><tbody>` +
    rows
      .map(
        (row) =>
          `<tr>${keys.map((k) => `<td>${escapeHtml(row[k] ?? '')}</td>`).join('')}</tr>`,
      )
      .join('') +
    `</tbody></table></div>`
  );
}

function formatLopaVal(value: number | null, setup: LopaSetup): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return setup.numbers === 'factor' ? frequencyWords(value, 'factor') : `${scientific(value)} /yr`;
}

function formatCredit(pfd: number, setup: LopaSetup): string {
  return setup.numbers === 'factor' ? `RRF ${times(1 / pfd)}` : `PFD ${scientific(pfd)}`;
}

function worstRiskForCauses(matrix: Matrix, entries: Entries, causes: string[], stageId: string): RiskLevel | undefined {
  if (!stageId) return undefined;
  const ranks = causes.flatMap((id) => {
    const cause = entries.get(id);
    return cause ? (ratingOf(matrix, cause, stageId).worst?.risk ?? []) : [];
  });
  return ranks.sort((a, b) => matrix.risks.indexOf(b) - matrix.risks.indexOf(a))[0];
}

function riskBadgeHtml(label: string, color: string): string {
  if (!label) return '<span class="muted">—</span>';
  const hex = normalizeHex(color, '#e2e8f0');
  const ink = textOn(hex);
  return `<span class="risk-badge" style="background:${hex};color:${ink}">${escapeHtml(label)}</span>`;
}

function isHighRisk(matrix: Matrix, risk: RiskLevel | undefined): boolean {
  if (!risk || matrix.risks.length === 0) return false;
  const idx = matrix.risks.findIndex((r) => r.id === risk.id);
  if (idx < 0) return false;
  if (matrix.risks.length >= 4) return idx >= matrix.risks.length - 2;
  return idx === matrix.risks.length - 1;
}

type ScenarioRecord = {
  causeId: string;
  ref: string;
  nodeId: string;
  nodeLabel: string;
  deviationLabel: string;
  causeText: string;
  consequenceText: string;
  safeguardsText: string;
  recommendationsText: string;
  lopaNotesText: string;
  preCellKey: string;
  postCellKey: string;
  preRiskName: string;
  postRiskName: string;
  preRiskColor: string;
  postRiskColor: string;
  preLabel: string;
  postLabel: string;
  owners: string[];
  statuses: string[];
  extraCells: string[];
  searchBlob: string;
};

type ActionRecord = {
  itemId: string;
  ref: string;
  text: string;
  priority: string;
  owner: string;
  status: string;
  dueDate: string;
  closureDate: string;
  closureNotes: string;
  causeRefs: string;
  nodeIds: string[];
  nodeNames: string;
  worstPre: RiskLevel | undefined;
  worstPost: RiskLevel | undefined;
  lopaStatus: string;
  isOpen: boolean;
  searchBlob: string;
};

type LopaRecord = {
  sheetNumber: number;
  title: string;
  linkedCauseRef: string;
  nodeId: string;
  nodeLabel: string;
  consequence: string;
  severity: string;
  initiatingEvent: string;
  frequency: string;
  target: string;
  countedLayers: string;
  modifiers: string;
  mitigated: string;
  verdictState: 'met' | 'short' | 'incomplete';
  verdictText: string;
  silBand: string;
  warnings: string;
  searchBlob: string;
};

function buildMatrixTableHtml(
  matrix: Matrix,
  stageId: string,
  stageLabel: string,
  counts: Map<string, number>,
): string {
  if (!matrix.severities.length || !matrix.likelihoods.length) {
    return '<p class="muted">No risk matrix configured for this study.</p>';
  }
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse();
  const across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const corner = matrix.severityOnRows ? 'Severity \\ Freq' : 'Freq \\ Severity';

  const headerCells = across
    .map((lv) => `<th><span class="mx-code">${escapeHtml(lv.code)}</span><span class="mx-name">${escapeHtml(lv.name)}</span></th>`)
    .join('');

  const bodyRows = down
    .map((rowLv) => {
      const cells = across
        .map((colLv) => {
          const lLv = matrix.severityOnRows ? colLv : rowLv;
          const sLv = matrix.severityOnRows ? rowLv : colLv;
          const risk = rankAt(matrix, lLv.id, sLv.id);
          const hex = normalizeHex(risk?.color, '#e2e8f0');
          const ink = textOn(hex);
          const cellKey = `${sLv.code}|${lLv.code}`;
          const count = counts.get(cellKey) ?? 0;
          const riskName = risk?.name ?? '';
          const title = `${stageLabel}: Severity ${sLv.code} (${sLv.name}) × Frequency ${lLv.code} (${lLv.name}) — ${riskName || 'Unranked'} (${count} scenario${count === 1 ? '' : 's'}). Click to filter.`;
          const zeroClass = count === 0 ? ' is-zero' : ' has-count';
          return (
            `<td><button type="button" class="mx-cell${zeroClass}"` +
            ` data-mx-stage="${escapeHtml(stageId)}"` +
            ` data-mx-cell="${escapeHtml(cellKey)}"` +
            ` data-mx-label="${escapeHtml(`${sLv.code}${lLv.code} ${riskName} (${stageLabel})`)}"` +
            ` title="${escapeHtml(title)}"` +
            ` style="background:${hex};color:${ink}">` +
            `<span class="mx-count">${count}</span>` +
            `<span class="mx-rank">${escapeHtml(riskName)}</span>` +
            `</button></td>`
          );
        })
        .join('');
      return `<tr><th><span class="mx-code">${escapeHtml(rowLv.code)}</span><span class="mx-name">${escapeHtml(rowLv.name)}</span></th>${cells}</tr>`;
    })
    .join('');

  return (
    `<div class="mx-panel">` +
    `<div class="mx-panel-title">${escapeHtml(stageLabel)}</div>` +
    `<div class="table-wrap"><table class="mx-table"><thead><tr><th class="mx-corner">${escapeHtml(corner)}</th>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>` +
    `</div>`
  );
}

/**
 * Generates a single self-contained offline interactive HTML client report.
 * Zero external requests; all CSS & JS inline; all dynamic strings strictly HTML-escaped.
 */
export function makeInteractiveHtmlReport(
  entries: Entries,
  studyTitle: string,
  today: string,
  extras: InteractiveHtmlExtras = {},
): string {
  const study = read(entries, studyTitle, today);
  const { index, matrix, nodes, refs, items, words, report, sheets } = study;
  const accent = normalizeHex(report.accent, '#0f6cbd');
  const accentInk = textOn(accent);

  const preStage = matrix.stages[0];
  const postStage = matrix.stages.length > 1 ? matrix.stages[matrix.stages.length - 1] : matrix.stages[0];
  const preStageId = preStage?.id ?? 'before';
  const postStageId = postStage?.id ?? preStageId;
  const preStageLabel = preStage?.name ?? 'Pre-Mitigation';
  const postStageLabel = postStage?.name ?? 'Post-Mitigation';

  // Map LOPA notes by cause id
  const lopaByCause = new Map<string, string[]>();
  sheets.forEach(({ sheet, verdict }, i) => {
    const from = sheet.values[KEY.from] ?? '';
    if (!from) return;
    const note = `LOPA ${i + 1}: ${shortAnswer(verdict)}`;
    lopaByCause.set(from, [...(lopaByCause.get(from) ?? []), note]);
  });

  // Extra visible non-builtin HAZOP columns
  const allCols = reportColumns(entries).filter((c) => !report.leftOutColumns.includes(c.id));
  const extraHazopCols = allCols.filter(
    (c) =>
      c.type !== 'risk' &&
      c.id !== 'cause' &&
      c.id !== 'consequence' &&
      c.id !== 'safeguards' &&
      c.id !== 'recommendations',
  );

  const preMatrixCounts = new Map<string, number>();
  const postMatrixCounts = new Map<string, number>();
  const causeNodeMap = new Map<string, { nodeId: string; nodeLabel: string; devLabel: string }>();

  const scenarios: ScenarioRecord[] = [];
  let highRiskPreCount = 0;
  let highRiskPostCount = 0;

  for (const { node, number } of nodes) {
    const nodeLabel = `${number}. ${node.text}`.trim();
    index.childrenOf(node.id).forEach((deviation, d) => {
      const devLabel = `${number}.${d + 1} ${deviation.text}`.trim();
      const causes = index.childrenOf(deviation.id);
      for (const cause of causes) {
        const ref = refs.get(cause.id) ?? '';
        causeNodeMap.set(cause.id, { nodeId: node.id, nodeLabel, devLabel });

        const preRating = preStage ? ratingOf(matrix, cause, preStage.id) : { severities: {} };
        const postRating = postStage ? ratingOf(matrix, cause, postStage.id) : { severities: {} };

        const preWorst = preRating.worst;
        const preLik = preRating.likelihood;
        const postWorst = postRating.worst;
        const postLik = postRating.likelihood;

        const preCellKey = preWorst && preLik ? `${preWorst.severity.code}|${preLik.code}` : '';
        const postCellKey = postWorst && postLik ? `${postWorst.severity.code}|${postLik.code}` : '';
        if (preCellKey) preMatrixCounts.set(preCellKey, (preMatrixCounts.get(preCellKey) ?? 0) + 1);
        if (postCellKey) postMatrixCounts.set(postCellKey, (postMatrixCounts.get(postCellKey) ?? 0) + 1);

        if (isHighRisk(matrix, preWorst?.risk)) highRiskPreCount += 1;
        if (isHighRisk(matrix, postWorst?.risk)) highRiskPostCount += 1;

        const preLabel = preWorst && preLik ? `${preWorst.severity.code}${preLik.code} ${preWorst.risk.name}` : '';
        const postLabel = postWorst && postLik ? `${postWorst.severity.code}${postLik.code} ${postWorst.risk.name}` : '';

        const itemLines = (kind: ItemKind) =>
          linkedItems(entries, index, cause.id, kind)
            .map(({ item }) => `${items.get(item.id)?.ref ?? ''} ${item.text}`.trim())
            .join('\n');

        const linkedRecs = linkedItems(entries, index, cause.id, 'recommendation');
        const recOwners = [...new Set(linkedRecs.map(({ item }) => readTrackingField(item.values, 'owner').trim()).filter(Boolean))];
        const recStatuses = [...new Set(linkedRecs.map(({ item }) => readTrackingField(item.values, 'status').trim() || 'Open'))];

        const safeguardsText = itemLines('safeguard');
        const recommendationsText = itemLines('recommendation');
        const lopaNotesText = (lopaByCause.get(cause.id) ?? []).join('\n');
        const extraCells = extraHazopCols.map((col) => ownText(col, cause));

        scenarios.push({
          causeId: cause.id,
          ref,
          nodeId: node.id,
          nodeLabel,
          deviationLabel: devLabel,
          causeText: cause.text,
          consequenceText: cause.detail,
          safeguardsText,
          recommendationsText,
          lopaNotesText,
          preCellKey,
          postCellKey,
          preRiskName: preWorst?.risk.name ?? '',
          postRiskName: postWorst?.risk.name ?? '',
          preRiskColor: preWorst?.risk.color ?? '',
          postRiskColor: postWorst?.risk.color ?? '',
          preLabel,
          postLabel,
          owners: recOwners,
          statuses: recStatuses,
          extraCells,
          searchBlob: [
            ref,
            nodeLabel,
            devLabel,
            cause.text,
            cause.detail,
            safeguardsText,
            recommendationsText,
            lopaNotesText,
            preLabel,
            postLabel,
            ...recOwners,
            ...extraCells,
          ]
            .join(' ')
            .toLowerCase(),
        });
      }
    });
  }

  // Action Register rows
  const actionRows: ActionRecord[] = [];
  for (const { ref, item, causes } of items.values()) {
    if (!ref.startsWith('R')) continue;
    const owner = readTrackingField(item.values, 'owner').trim();
    const rawStatus = readTrackingField(item.values, 'status').trim();
    const status = rawStatus || 'Open';
    const dueDate = readTrackingField(item.values, 'dueDate').trim();
    const closureDate = readTrackingField(item.values, 'closureDate').trim();
    const closureNotes = readTrackingField(item.values, 'closureNotes').trim();
    const worstPre = worstRiskForCauses(matrix, entries, causes, preStageId);
    const worstPost = worstRiskForCauses(matrix, entries, causes, postStageId);
    const priority =
      (item.values.priority ?? item.values['rec.priority'] ?? item.values['col.priority'] ?? '').trim() ||
      worstPre?.name ||
      '';
    const causeRefs = causes.map((id) => refs.get(id) ?? '').filter(Boolean).join(', ');
    const nodeIds = [...new Set(causes.map((id) => causeNodeMap.get(id)?.nodeId ?? '').filter(Boolean))];
    const nodeNames = [...new Set(causes.map((id) => causeNodeMap.get(id)?.nodeLabel ?? '').filter(Boolean))].join('; ');
    const lopaStatus = [...new Set(causes.flatMap((id) => lopaByCause.get(id) ?? []))].join('\n');
    const isOpen = !CLOSED_STATUSES.has(status.toLowerCase());

    actionRows.push({
      itemId: item.id,
      ref,
      text: item.text,
      priority,
      owner,
      status,
      dueDate,
      closureDate,
      closureNotes,
      causeRefs,
      nodeIds,
      nodeNames,
      worstPre,
      worstPost,
      lopaStatus,
      isOpen,
      searchBlob: [
        ref,
        item.text,
        priority,
        owner,
        status,
        dueDate,
        closureDate,
        closureNotes,
        causeRefs,
        nodeNames,
        lopaStatus,
      ]
        .join(' ')
        .toLowerCase(),
    });
  }

  // LOPA Summary rows
  const lopaSetup = lopaOf(entries);
  const lopaRows: LopaRecord[] = sheets.map(({ sheet, input, verdict }, i) => {
    const from = causeOf(entries, sheet);
    const linkedCauseRef = from?.cause ? (refs.get(from.cause.id) ?? '') : '';
    const nodeInfo = from?.cause ? causeNodeMap.get(from.cause.id) : undefined;
    const severity = matrix.severities.find((s) => s.id === sheet.values[KEY.severity]);
    const sum = sumOf(input, lopaSetup);
    const countedLayers = rowsOf(index, sheet.id, 'layer')
      .map((layer) => {
        const given = layerInput(layer, lopaSetup);
        if (notCounted(given, lopaSetup)) return '';
        const pfd = asChance(given.pfd);
        return pfd === null ? layer.text : `${layer.text} (${formatCredit(pfd, lopaSetup)})`;
      })
      .filter(Boolean)
      .join('\n');
    const modifiers = lopaSetup.showModifiers
      ? rowsOf(index, sheet.id, 'modifier')
          .map((m) => {
            const raw = m.values[KEY.chance] ?? '';
            const chance = asChance(raw);
            if (chance === null) return raw ? `${m.text} (${raw})` : m.text;
            return `${m.text} (${lopaSetup.numbers === 'factor' ? `RRF ${times(1 / chance)}` : scientific(chance)})`;
          })
          .join('\n')
      : '';
    const verdictText =
      verdict.state === 'met'
        ? 'Target met'
        : verdict.state === 'short'
          ? `Short by ${times(verdict.factor)}`
          : `Incomplete: ${verdict.reason}`;
    const silBand = verdict.state === 'short' ? silFor(verdict.factor) : '—';
    const warnings = verdict.state === 'incomplete' ? '' : verdict.warnings.join('\n');

    return {
      sheetNumber: i + 1,
      title: sheet.text || `LOPA ${i + 1}`,
      linkedCauseRef,
      nodeId: nodeInfo?.nodeId ?? '',
      nodeLabel: nodeInfo?.nodeLabel ?? '',
      consequence: sheet.detail,
      severity: severity ? `${severity.code} ${severity.name}` : '—',
      initiatingEvent: sheet.values[KEY.event] ?? '',
      frequency: formatLopaVal(sum.frequency, lopaSetup),
      target: formatLopaVal(input.target, lopaSetup),
      countedLayers,
      modifiers,
      mitigated: formatLopaVal(verdict.state === 'incomplete' ? null : verdict.mitigated, lopaSetup),
      verdictState: verdict.state,
      verdictText,
      silBand,
      warnings,
      searchBlob: [
        `LOPA ${i + 1}`,
        sheet.text,
        linkedCauseRef,
        nodeInfo?.nodeLabel ?? '',
        sheet.detail,
        sheet.values[KEY.event] ?? '',
        countedLayers,
        verdictText,
        silBand,
      ]
        .join(' ')
        .toLowerCase(),
    };
  });

  const openRecCount = actionRows.filter((r) => r.isOpen).length;
  const lopaGapCount = lopaRows.filter((r) => r.verdictState === 'short').length;

  // Filter dropdown options
  const nodeOptions = nodes.map(({ node, number }) => ({
    id: node.id,
    label: `${number}. ${node.text}`.trim(),
  }));
  const riskOptions = [
    ...new Set([
      ...matrix.risks.map((r) => r.name),
      ...actionRows.map((a) => a.priority).filter(Boolean),
    ]),
  ];
  const ownerOptions = [...new Set(actionRows.map((a) => a.owner).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
  const statusOptions = [...new Set(actionRows.map((a) => a.status).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );

  // Appendices
  const appendixSections: { id: string; title: string; html: string }[] = [];
  if (extras.attendanceMarkdown?.trim()) {
    appendixSections.push({
      id: 'appendix-attendance',
      title: 'Attendance & Team Sign-In',
      html: renderSafeMarkdown(extras.attendanceMarkdown),
    });
  }
  if (extras.parkingLotMarkdown?.trim()) {
    appendixSections.push({
      id: 'appendix-parking-lot',
      title: 'PSI & Parking Lot',
      html: renderSafeMarkdown(extras.parkingLotMarkdown),
    });
  }
  if (extras.sceRows && extras.sceRows.length > 0) {
    appendixSections.push({
      id: 'appendix-sce',
      title: 'Safety-Critical Elements (SCE)',
      html: renderObjectTable(extras.sceRows, [
        'tag',
        'name',
        'criticality',
        'performanceStandard',
        'linkedSafeguard',
        'notes',
      ]),
    });
  }
  if (extras.mocRows && extras.mocRows.length > 0) {
    appendixSections.push({
      id: 'appendix-moc',
      title: 'Management of Change (MOC)',
      html: renderObjectTable(extras.mocRows, ['mocNumber', 'title', 'status', 'owner', 'linkedRef', 'notes']),
    });
  }
  if (extras.extraAppendices && extras.extraAppendices.length > 0) {
    extras.extraAppendices.forEach((extra, idx) => {
      appendixSections.push({
        id: `appendix-extra-${idx + 1}`,
        title: extra.title || `Appendix ${idx + 1}`,
        html: renderSafeMarkdown(extra.content),
      });
    });
  }
  const hasAppendices = appendixSections.length > 0;

  // Risk distribution summary rows
  const riskDistRows = [...matrix.risks]
    .reverse()
    .map((risk) => {
      const preCnt = scenarios.filter((s) => s.preRiskName === risk.name).length;
      const postCnt = scenarios.filter((s) => s.postRiskName === risk.name).length;
      return `<tr><td>${riskBadgeHtml(risk.name, risk.color)}</td><td class="num">${preCnt}</td><td class="num">${postCnt}</td><td>${escapeHtml(risk.action)}</td></tr>`;
    })
    .join('');
  const unratedPre = scenarios.filter((s) => !s.preRiskName).length;
  const unratedPost = scenarios.filter((s) => !s.postRiskName).length;

  const metaFacts: [string, string][] = (
    [
      ['Client', words.client ?? ''],
      ['Site / Unit', words.site ?? ''],
      ['Project No.', words.project ?? ''],
      ['Revision', words.revision ?? ''],
      ['Date', words.date ?? today],
      ['Facilitator', words.facilitator ?? ''],
      ['Scribe', words.scribe ?? ''],
    ] as [string, string][]
  ).filter(([, val]) => val.trim().length > 0);

  const displayTitle = words.title || studyTitle || 'HAZOP / LOPA Study Report';
  const displaySubtitle = words.subtitle || '';

  const preMatrixHtml = buildMatrixTableHtml(matrix, preStageId, preStageLabel, preMatrixCounts);
  const postMatrixHtml = buildMatrixTableHtml(matrix, postStageId, postStageLabel, postMatrixCounts);

  const scenarioTableRows = scenarios
    .map((s) => {
      const extraTds = s.extraCells.map((val) => `<td>${escapeHtml(val)}</td>`).join('');
      return (
        `<tr data-row="scenario"` +
        ` data-node="${escapeHtml(s.nodeId)}"` +
        ` data-pre-risk="${escapeHtml(s.preRiskName.toLowerCase())}"` +
        ` data-post-risk="${escapeHtml(s.postRiskName.toLowerCase())}"` +
        ` data-pre-cell="${escapeHtml(s.preCellKey)}"` +
        ` data-post-cell="${escapeHtml(s.postCellKey)}"` +
        ` data-owners="${escapeHtml(s.owners.map((o) => o.toLowerCase()).join('|'))}"` +
        ` data-statuses="${escapeHtml(s.statuses.map((st) => st.toLowerCase()).join('|'))}"` +
        ` data-search="${escapeHtml(s.searchBlob)}">` +
        `<td class="mono nowrap">${escapeHtml(s.ref)}</td>` +
        `<td>${escapeHtml(s.nodeLabel)}</td>` +
        `<td>${escapeHtml(s.deviationLabel)}</td>` +
        `<td>${escapeHtml(s.causeText)}</td>` +
        `<td>${escapeHtml(s.consequenceText)}</td>` +
        `<td>${riskBadgeHtml(s.preLabel, s.preRiskColor)}</td>` +
        `<td class="pre-wrap">${escapeHtml(s.safeguardsText)}</td>` +
        `<td>${riskBadgeHtml(s.postLabel, s.postRiskColor)}</td>` +
        `<td class="pre-wrap">${escapeHtml(s.recommendationsText)}</td>` +
        `<td class="pre-wrap">${escapeHtml(s.lopaNotesText)}</td>` +
        extraTds +
        `</tr>`
      );
    })
    .join('\n');

  const actionTableRows = actionRows
    .map((a) => {
      const statusClass = a.isOpen ? 'status-open' : 'status-closed';
      return (
        `<tr data-row="action"` +
        ` data-nodes="${escapeHtml(a.nodeIds.join('|'))}"` +
        ` data-risk="${escapeHtml([a.priority, a.worstPre?.name ?? '', a.worstPost?.name ?? ''].map((x) => x.toLowerCase()).join('|'))}"` +
        ` data-owner="${escapeHtml(a.owner.toLowerCase())}"` +
        ` data-status="${escapeHtml(a.status.toLowerCase())}"` +
        ` data-search="${escapeHtml(a.searchBlob)}">` +
        `<td class="mono nowrap"><strong>${escapeHtml(a.ref)}</strong></td>` +
        `<td>${escapeHtml(a.text)}</td>` +
        `<td>${a.worstPre ? riskBadgeHtml(a.priority || a.worstPre.name, a.worstPre.color) : escapeHtml(a.priority || '—')}</td>` +
        `<td>${escapeHtml(a.owner || '—')}</td>` +
        `<td><span class="status-pill ${statusClass}">${escapeHtml(a.status)}</span></td>` +
        `<td class="mono nowrap">${escapeHtml(a.dueDate || '—')}</td>` +
        `<td class="mono nowrap">${escapeHtml(a.closureDate || '—')}</td>` +
        `<td class="pre-wrap">${escapeHtml(a.closureNotes || '')}</td>` +
        `<td class="mono">${escapeHtml(a.causeRefs)}</td>` +
        `<td>${escapeHtml(a.nodeNames)}</td>` +
        `<td class="pre-wrap">${escapeHtml(a.lopaStatus)}</td>` +
        `</tr>`
      );
    })
    .join('\n');

  const lopaTableRows = lopaRows
    .map((l) => {
      const vClass =
        l.verdictState === 'met' ? 'status-closed' : l.verdictState === 'short' ? 'status-gap' : 'status-open';
      return (
        `<tr data-row="lopa"` +
        ` data-node="${escapeHtml(l.nodeId)}"` +
        ` data-status="${escapeHtml(l.verdictState)}"` +
        ` data-search="${escapeHtml(l.searchBlob)}">` +
        `<td class="mono nowrap">LOPA ${l.sheetNumber}</td>` +
        `<td><strong>${escapeHtml(l.title)}</strong></td>` +
        `<td class="mono nowrap">${escapeHtml(l.linkedCauseRef || '—')}</td>` +
        `<td>${escapeHtml(l.consequence)}</td>` +
        `<td class="nowrap">${escapeHtml(l.severity)}</td>` +
        `<td>${escapeHtml(l.initiatingEvent)}</td>` +
        `<td class="mono nowrap">${escapeHtml(l.frequency)}</td>` +
        `<td class="mono nowrap">${escapeHtml(l.target)}</td>` +
        `<td class="pre-wrap">${escapeHtml(l.countedLayers)}</td>` +
        `<td class="mono nowrap">${escapeHtml(l.mitigated)}</td>` +
        `<td><span class="status-pill ${vClass}">${escapeHtml(l.verdictText)}</span></td>` +
        `<td class="nowrap">${escapeHtml(l.silBand)}</td>` +
        `</tr>`
      );
    })
    .join('\n');

  const reportMetaJson = safeJsonForScript({
    preStageId,
    postStageId,
    totalScenarios: scenarios.length,
    totalActions: actionRows.length,
    totalLopa: lopaRows.length,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${escapeHtml(displayTitle)} — Interactive Report</title>
<style>
:root {
  --accent: ${accent};
  --accent-ink: ${accentInk};
  --bg: #f4f6f9;
  --surface: #ffffff;
  --surface-2: #f8fafc;
  --ink: #18212d;
  --ink-2: #4a5567;
  --stroke: #dde4ed;
  --radius: 8px;
  --danger-bg: #fee2e2;
  --danger-ink: #991b1b;
  --ok-bg: #dcfce7;
  --ok-ink: #166534;
  --warn-bg: #fef3c7;
  --warn-ink: #92400e;
}
*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--ink);
  background: var(--bg);
  font-variant-numeric: tabular-nums;
}
.report-header {
  background: var(--surface);
  border-bottom: 3px solid var(--accent);
  padding: 20px 28px 16px;
}
.report-header-inner {
  max-width: 1400px;
  margin: 0 auto;
}
.report-kicker {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--accent);
  font-weight: 700;
  margin-bottom: 4px;
}
.report-title {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  color: var(--ink);
}
.report-subtitle {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--ink-2);
}
.meta-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--stroke);
  font-size: 12.5px;
}
.meta-item strong { color: var(--ink-2); font-weight: 600; margin-right: 4px; }
.nav-bar {
  background: var(--surface);
  border-bottom: 1px solid var(--stroke);
  position: sticky;
  top: 0;
  z-index: 20;
}
.nav-inner {
  max-width: 1400px;
  margin: 0 auto;
  padding: 0 28px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.tabs {
  display: flex;
  gap: 4px;
  overflow-x: auto;
}
.tab-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 12px 14px;
  font: inherit;
  font-weight: 600;
  color: var(--ink-2);
  cursor: pointer;
  border-bottom: 2px solid transparent;
  white-space: nowrap;
}
.tab-btn:hover { color: var(--ink); }
.tab-btn.is-active {
  color: var(--accent);
  border-bottom-color: var(--accent);
}
.tab-count {
  display: inline-block;
  margin-left: 5px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--bg);
  color: var(--ink-2);
}
.print-btn {
  appearance: none;
  border: 1px solid var(--stroke);
  background: var(--surface-2);
  color: var(--ink);
  border-radius: 6px;
  padding: 6px 12px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.print-btn:hover { border-color: var(--accent); color: var(--accent); }
.main {
  max-width: 1400px;
  margin: 0 auto;
  padding: 20px 28px 40px;
}
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  margin-bottom: 16px;
  background: var(--surface);
  border: 1px solid var(--stroke);
  border-radius: var(--radius);
}
.filter-bar input[type="search"],
.filter-bar select {
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--stroke);
  border-radius: 6px;
  background: var(--surface);
  color: var(--ink);
  font: inherit;
  font-size: 12.5px;
}
.filter-bar input[type="search"] { flex: 1 1 220px; min-width: 180px; }
.filter-bar select { min-width: 130px; max-width: 220px; }
.filter-clear {
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--stroke);
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--ink-2);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.filter-clear:hover { color: var(--ink); border-color: var(--ink-2); }
.active-matrix-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 12px;
  font-weight: 600;
}
.active-matrix-pill button {
  appearance: none;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-weight: 700;
  padding: 0 2px;
}
.filter-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--ink-2);
  font-weight: 600;
}
.tab-panel { display: none; }
.tab-panel.is-active { display: block; }
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}
.kpi-card {
  background: var(--surface);
  border: 1px solid var(--stroke);
  border-radius: var(--radius);
  padding: 14px 16px;
  border-top: 3px solid var(--accent);
}
.kpi-card.is-warn { border-top-color: #d97706; }
.kpi-card.is-danger { border-top-color: #dc2626; }
.kpi-card.is-ok { border-top-color: #16a34a; }
.kpi-label { font-size: 12px; color: var(--ink-2); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
.kpi-value { font-size: 28px; font-weight: 700; color: var(--ink); margin-top: 4px; line-height: 1.15; }
.kpi-sub { font-size: 12px; color: var(--ink-2); margin-top: 4px; }
.card {
  background: var(--surface);
  border: 1px solid var(--stroke);
  border-radius: var(--radius);
  padding: 16px 18px;
  margin-bottom: 18px;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.card-title { margin: 0; font-size: 15px; font-weight: 700; color: var(--ink); }
.card-hint { font-size: 12px; color: var(--ink-2); }
.seg-group {
  display: inline-flex;
  border: 1px solid var(--stroke);
  border-radius: 6px;
  overflow: hidden;
  background: var(--surface-2);
}
.seg-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 6px 12px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-2);
  cursor: pointer;
}
.seg-btn.is-active {
  background: var(--accent);
  color: var(--accent-ink);
}
.mx-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
}
.mx-grid.is-side-by-side {
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
}
.mx-panel-title {
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 8px;
  color: var(--ink);
}
.mx-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
.mx-table th, .mx-table td {
  border: 1px solid var(--stroke);
  padding: 4px;
  text-align: center;
  vertical-align: middle;
}
.mx-table th {
  background: var(--surface-2);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ink-2);
  padding: 6px 4px;
}
.mx-corner { width: 112px; }
.mx-code { display: block; font-weight: 700; color: var(--ink); }
.mx-name { display: block; font-size: 10.5px; font-weight: 500; }
.mx-cell {
  width: 100%;
  min-height: 48px;
  border: 2px solid transparent;
  border-radius: 5px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 4px;
  font: inherit;
  transition: transform 100ms ease, box-shadow 100ms ease;
}
.mx-cell:hover {
  transform: translateY(-1px);
  box-shadow: 0 2px 6px rgba(0,0,0,0.16);
}
.mx-cell.is-zero { opacity: 0.52; }
.mx-cell.is-selected {
  border-color: var(--ink);
  box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--accent);
  opacity: 1;
}
.mx-count { font-size: 17px; font-weight: 700; line-height: 1.1; }
.mx-rank { font-size: 10.5px; font-weight: 600; opacity: 0.92; }
.table-wrap { overflow-x: auto; }
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.data-table th, .data-table td {
  border-bottom: 1px solid var(--stroke);
  padding: 8px 10px;
  text-align: left;
  vertical-align: top;
}
.data-table thead th {
  background: var(--surface-2);
  color: var(--ink-2);
  font-weight: 700;
  font-size: 12px;
  white-space: nowrap;
}
.data-table tbody tr:hover { background: #f8fbff; }
.data-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.nowrap { white-space: nowrap; }
.pre-wrap { white-space: pre-wrap; }
.muted { color: var(--ink-2); }
.risk-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
}
.status-pill {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
}
.status-open { background: var(--warn-bg); color: var(--warn-ink); }
.status-closed { background: var(--ok-bg); color: var(--ok-ink); }
.status-gap { background: var(--danger-bg); color: var(--danger-ink); }
.empty-state {
  padding: 28px 16px;
  text-align: center;
  color: var(--ink-2);
}
.md-heading { margin: 14px 0 6px; font-weight: 700; color: var(--ink); }
.md-para { margin: 0 0 8px; }
.md-list { margin: 0 0 10px 18px; padding: 0; }
.md-list li { margin-bottom: 4px; }
.report-footer {
  max-width: 1400px;
  margin: 0 auto;
  padding: 16px 28px 28px;
  border-top: 1px solid var(--stroke);
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--ink-2);
}
.is-hidden { display: none !important; }
@media print {
  body { background: #ffffff; font-size: 10.5pt; }
  .nav-bar, .filter-bar, .seg-group, .print-btn, .card-hint { display: none !important; }
  .tab-panel { display: block !important; page-break-before: auto; margin-bottom: 18pt; }
  .card { border: 1px solid #cbd5e1; break-inside: avoid; }
  .data-table tr { break-inside: avoid; }
  .risk-badge, .status-pill, .mx-cell, .kpi-card {
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .mx-grid { grid-template-columns: 1fr 1fr !important; }
  .mx-panel { display: block !important; }
}
</style>
</head>
<body>
<header class="report-header">
  <div class="report-header-inner">
    <div class="report-kicker">Process Hazard Analysis — Interactive Client Report</div>
    <h1 class="report-title">${escapeHtml(displayTitle)}</h1>
    ${displaySubtitle ? `<p class="report-subtitle">${escapeHtml(displaySubtitle)}</p>` : ''}
    ${
      metaFacts.length
        ? `<div class="meta-strip">${metaFacts
            .map(([k, v]) => `<span class="meta-item"><strong>${escapeHtml(k)}:</strong>${escapeHtml(v)}</span>`)
            .join('')}</div>`
        : ''
    }
  </div>
</header>

<nav class="nav-bar" aria-label="Report sections">
  <div class="nav-inner">
    <div class="tabs" role="tablist">
      <button type="button" class="tab-btn is-active" role="tab" aria-selected="true" data-tab="summary">Executive Summary</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="hazop">HAZOP Scenarios<span class="tab-count">${scenarios.length}</span></button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="actions">Action Register<span class="tab-count">${actionRows.length}</span></button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="lopa">LOPA Summary<span class="tab-count">${lopaRows.length}</span></button>
      ${
        hasAppendices
          ? `<button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="appendices">Appendices<span class="tab-count">${appendixSections.length}</span></button>`
          : ''
      }
    </div>
    <button type="button" class="print-btn" id="hw-print-btn">Print / Save PDF</button>
  </div>
</nav>

<main class="main">
  <div class="filter-bar" id="hw-filter-bar">
    <input type="search" id="hw-search" placeholder="Search scenarios, causes, recommendations, LOPA..." aria-label="Search report"/>
    <select id="hw-filter-node" aria-label="Filter by node">
      <option value="">All Nodes</option>
      ${nodeOptions.map((n) => `<option value="${escapeHtml(n.id)}">${escapeHtml(n.label)}</option>`).join('')}
    </select>
    <select id="hw-filter-risk" aria-label="Filter by priority or risk band">
      <option value="">All Risk Bands / Priorities</option>
      ${riskOptions.map((r) => `<option value="${escapeHtml(r.toLowerCase())}">${escapeHtml(r)}</option>`).join('')}
    </select>
    <select id="hw-filter-owner" aria-label="Filter by owner">
      <option value="">All Owners</option>
      ${ownerOptions.map((o) => `<option value="${escapeHtml(o.toLowerCase())}">${escapeHtml(o)}</option>`).join('')}
    </select>
    <select id="hw-filter-status" aria-label="Filter by status">
      <option value="">All Statuses</option>
      ${statusOptions.map((st) => `<option value="${escapeHtml(st.toLowerCase())}">${escapeHtml(st)}</option>`).join('')}
    </select>
    <span id="hw-matrix-pill" class="active-matrix-pill is-hidden">
      <span id="hw-matrix-pill-text"></span>
      <button type="button" id="hw-matrix-pill-clear" aria-label="Clear matrix cell filter">✕</button>
    </span>
    <button type="button" class="filter-clear" id="hw-filter-clear">Reset Filters</button>
    <span class="filter-count" id="hw-filter-count"></span>
  </div>

  <!-- TAB 1: EXECUTIVE SUMMARY -->
  <section class="tab-panel is-active" data-panel="summary">
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Nodes</div>
        <div class="kpi-value">${nodes.length}</div>
        <div class="kpi-sub">Process nodes in scope</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Causes / Scenarios</div>
        <div class="kpi-value">${scenarios.length}</div>
        <div class="kpi-sub">Evaluated HAZOP scenarios</div>
      </div>
      <div class="kpi-card${highRiskPostCount > 0 ? ' is-danger' : ' is-ok'}">
        <div class="kpi-label">High-Risk Findings</div>
        <div class="kpi-value">${highRiskPreCount}</div>
        <div class="kpi-sub">${highRiskPostCount} remaining post-mitigation</div>
      </div>
      <div class="kpi-card${openRecCount > 0 ? ' is-warn' : ' is-ok'}">
        <div class="kpi-label">Open Recommendations</div>
        <div class="kpi-value">${openRecCount}</div>
        <div class="kpi-sub">of ${actionRows.length} total actions</div>
      </div>
      <div class="kpi-card${lopaGapCount > 0 ? ' is-danger' : ' is-ok'}">
        <div class="kpi-label">LOPA Gaps</div>
        <div class="kpi-value">${lopaGapCount}</div>
        <div class="kpi-sub">of ${lopaRows.length} LOPA sheet${lopaRows.length === 1 ? '' : 's'}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Risk Matrix Heatmap (Pre- vs. Post-Mitigation)</h2>
          <div class="card-hint">Click any cell to filter the HAZOP Scenarios table by that severity &amp; frequency.</div>
        </div>
        <div class="seg-group" role="group" aria-label="Risk matrix display mode">
          <button type="button" class="seg-btn is-active" data-mx-mode="pre">Pre-Mitigation</button>
          <button type="button" class="seg-btn" data-mx-mode="post">Post-Mitigation</button>
          <button type="button" class="seg-btn" data-mx-mode="both">Side-by-Side</button>
        </div>
      </div>
      <div class="mx-grid" id="hw-mx-grid">
        <div id="hw-mx-pre">${preMatrixHtml}</div>
        <div id="hw-mx-post" class="is-hidden">${postMatrixHtml}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2 class="card-title">Scenario Distribution by Risk Band</h2>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Risk Band</th>
              <th class="num">${escapeHtml(preStageLabel)}</th>
              <th class="num">${escapeHtml(postStageLabel)}</th>
              <th>Required Action</th>
            </tr>
          </thead>
          <tbody>
            ${riskDistRows}
            <tr>
              <td class="muted">Not rated</td>
              <td class="num">${unratedPre}</td>
              <td class="num">${unratedPost}</td>
              <td class="muted">—</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- TAB 2: HAZOP SCENARIOS -->
  <section class="tab-panel" data-panel="hazop">
    <div class="card">
      <div class="card-head">
        <h2 class="card-title">HAZOP Scenarios</h2>
      </div>
      ${
        scenarios.length
          ? `<div class="table-wrap"><table class="data-table" id="hw-scenarios-table">
              <thead>
                <tr>
                  <th>Ref</th>
                  <th>Node</th>
                  <th>Deviation</th>
                  <th>Cause</th>
                  <th>Consequence</th>
                  <th>${escapeHtml(preStageLabel)}</th>
                  <th>Safeguards</th>
                  <th>${escapeHtml(postStageLabel)}</th>
                  <th>Recommendations</th>
                  <th>LOPA Notes</th>
                  ${extraHazopCols.map((c) => `<th>${escapeHtml(c.name)}</th>`).join('')}
                </tr>
              </thead>
              <tbody>${scenarioTableRows}</tbody>
            </table></div>`
          : '<div class="empty-state">No HAZOP scenarios recorded.</div>'
      }
    </div>
  </section>

  <!-- TAB 3: ACTION REGISTER -->
  <section class="tab-panel" data-panel="actions">
    <div class="card">
      <div class="card-head">
        <h2 class="card-title">Action Register</h2>
      </div>
      ${
        actionRows.length
          ? `<div class="table-wrap"><table class="data-table" id="hw-actions-table">
              <thead>
                <tr>
                  <th>Ref</th>
                  <th>Recommendation</th>
                  <th>Priority</th>
                  <th>Owner</th>
                  <th>Status</th>
                  <th>Due Date</th>
                  <th>Closure Date</th>
                  <th>Closure Notes</th>
                  <th>Linked Causes</th>
                  <th>Nodes</th>
                  <th>LOPA Status</th>
                </tr>
              </thead>
              <tbody>${actionTableRows}</tbody>
            </table></div>`
          : '<div class="empty-state">No recommendations recorded.</div>'
      }
    </div>
  </section>

  <!-- TAB 4: LOPA SUMMARY -->
  <section class="tab-panel" data-panel="lopa">
    <div class="card">
      <div class="card-head">
        <h2 class="card-title">LOPA Summary</h2>
      </div>
      ${
        lopaRows.length
          ? `<div class="table-wrap"><table class="data-table" id="hw-lopa-table">
              <thead>
                <tr>
                  <th>Sheet</th>
                  <th>Title</th>
                  <th>Cause Ref</th>
                  <th>Consequence</th>
                  <th>Severity</th>
                  <th>Initiating Event</th>
                  <th>Frequency</th>
                  <th>Target</th>
                  <th>Counted Layers</th>
                  <th>Mitigated</th>
                  <th>Verdict</th>
                  <th>SIL Band</th>
                </tr>
              </thead>
              <tbody>${lopaTableRows}</tbody>
            </table></div>`
          : '<div class="empty-state">No LOPA sheets recorded in this study.</div>'
      }
    </div>
  </section>

  ${
    hasAppendices
      ? `<!-- TAB 5: APPENDICES -->
  <section class="tab-panel" data-panel="appendices">
    ${appendixSections
      .map(
        (sec) => `<div class="card" id="${escapeHtml(sec.id)}">
      <div class="card-head"><h2 class="card-title">${escapeHtml(sec.title)}</h2></div>
      ${sec.html}
    </div>`,
      )
      .join('\n')}
  </section>`
      : ''
  }
</main>

<footer class="report-footer">
  <span>Generated with Hazwright</span>
  <span>${escapeHtml(words.date || today)}${words.revision ? ` · Rev ${escapeHtml(words.revision)}` : ''}</span>
</footer>

<script>
(function () {
  var META = ${reportMetaJson};
  var activeTab = 'summary';
  var matrixFilter = null; // { stage: string, cell: string, label: string }

  var tabBtns = Array.prototype.slice.call(document.querySelectorAll('.tab-btn'));
  var panels = Array.prototype.slice.call(document.querySelectorAll('.tab-panel'));
  var searchEl = document.getElementById('hw-search');
  var nodeEl = document.getElementById('hw-filter-node');
  var riskEl = document.getElementById('hw-filter-risk');
  var ownerEl = document.getElementById('hw-filter-owner');
  var statusEl = document.getElementById('hw-filter-status');
  var clearBtn = document.getElementById('hw-filter-clear');
  var countEl = document.getElementById('hw-filter-count');
  var matrixPill = document.getElementById('hw-matrix-pill');
  var matrixPillText = document.getElementById('hw-matrix-pill-text');
  var matrixPillClear = document.getElementById('hw-matrix-pill-clear');
  var mxGrid = document.getElementById('hw-mx-grid');
  var mxPre = document.getElementById('hw-mx-pre');
  var mxPost = document.getElementById('hw-mx-post');
  var segBtns = Array.prototype.slice.call(document.querySelectorAll('[data-mx-mode]'));
  var mxCells = Array.prototype.slice.call(document.querySelectorAll('.mx-cell'));
  var printBtn = document.getElementById('hw-print-btn');

  function setTab(name) {
    activeTab = name;
    tabBtns.forEach(function (btn) {
      var on = btn.getAttribute('data-tab') === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panels.forEach(function (panel) {
      panel.classList.toggle('is-active', panel.getAttribute('data-panel') === name);
    });
    applyFilters();
  }

  function setMatrixMode(mode) {
    segBtns.forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-mx-mode') === mode);
    });
    mxGrid.classList.toggle('is-side-by-side', mode === 'both');
    mxPre.classList.toggle('is-hidden', mode === 'post');
    mxPost.classList.toggle('is-hidden', mode === 'pre');
  }

  function updateMatrixSelectionUI() {
    mxCells.forEach(function (btn) {
      var selected =
        matrixFilter &&
        btn.getAttribute('data-mx-stage') === matrixFilter.stage &&
        btn.getAttribute('data-mx-cell') === matrixFilter.cell;
      btn.classList.toggle('is-selected', Boolean(selected));
    });
    if (matrixFilter) {
      matrixPillText.textContent = 'Matrix: ' + matrixFilter.label;
      matrixPill.classList.remove('is-hidden');
    } else {
      matrixPill.classList.add('is-hidden');
    }
  }

  function applyFilters() {
    var q = (searchEl.value || '').trim().toLowerCase();
    var node = nodeEl.value;
    var risk = riskEl.value;
    var owner = ownerEl.value;
    var status = statusEl.value;

    var scenRows = Array.prototype.slice.call(document.querySelectorAll('tr[data-row="scenario"]'));
    var scenShown = 0;
    scenRows.forEach(function (tr) {
      var ok = true;
      if (q && (tr.getAttribute('data-search') || '').indexOf(q) === -1) ok = false;
      if (ok && node && tr.getAttribute('data-node') !== node) ok = false;
      if (ok && risk) {
        var preR = tr.getAttribute('data-pre-risk') || '';
        var postR = tr.getAttribute('data-post-risk') || '';
        if (preR !== risk && postR !== risk) ok = false;
      }
      if (ok && owner) {
        var owners = (tr.getAttribute('data-owners') || '').split('|');
        if (owners.indexOf(owner) === -1) ok = false;
      }
      if (ok && status) {
        var statuses = (tr.getAttribute('data-statuses') || '').split('|');
        if (statuses.indexOf(status) === -1) ok = false;
      }
      if (ok && matrixFilter) {
        var cellAttr = matrixFilter.stage === META.postStageId && META.postStageId !== META.preStageId
          ? 'data-post-cell'
          : 'data-pre-cell';
        if (tr.getAttribute(cellAttr) !== matrixFilter.cell) ok = false;
      }
      tr.classList.toggle('is-hidden', !ok);
      if (ok) scenShown += 1;
    });

    var actRows = Array.prototype.slice.call(document.querySelectorAll('tr[data-row="action"]'));
    var actShown = 0;
    actRows.forEach(function (tr) {
      var ok = true;
      if (q && (tr.getAttribute('data-search') || '').indexOf(q) === -1) ok = false;
      if (ok && node) {
        var nList = (tr.getAttribute('data-nodes') || '').split('|');
        if (nList.indexOf(node) === -1) ok = false;
      }
      if (ok && risk) {
        var rList = (tr.getAttribute('data-risk') || '').split('|');
        if (rList.indexOf(risk) === -1) ok = false;
      }
      if (ok && owner && (tr.getAttribute('data-owner') || '') !== owner) ok = false;
      if (ok && status && (tr.getAttribute('data-status') || '') !== status) ok = false;
      tr.classList.toggle('is-hidden', !ok);
      if (ok) actShown += 1;
    });

    var lopaRows = Array.prototype.slice.call(document.querySelectorAll('tr[data-row="lopa"]'));
    var lopaShown = 0;
    lopaRows.forEach(function (tr) {
      var ok = true;
      if (q && (tr.getAttribute('data-search') || '').indexOf(q) === -1) ok = false;
      if (ok && node && tr.getAttribute('data-node') !== node) ok = false;
      tr.classList.toggle('is-hidden', !ok);
      if (ok) lopaShown += 1;
    });

    if (activeTab === 'hazop') {
      countEl.textContent = scenShown + ' / ' + META.totalScenarios + ' scenarios';
    } else if (activeTab === 'actions') {
      countEl.textContent = actShown + ' / ' + META.totalActions + ' actions';
    } else if (activeTab === 'lopa') {
      countEl.textContent = lopaShown + ' / ' + META.totalLopa + ' LOPA sheets';
    } else {
      countEl.textContent = scenShown + ' scenarios · ' + actShown + ' actions';
    }
  }

  tabBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setTab(btn.getAttribute('data-tab'));
    });
  });

  segBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setMatrixMode(btn.getAttribute('data-mx-mode'));
    });
  });

  mxCells.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var stage = btn.getAttribute('data-mx-stage') || '';
      var cell = btn.getAttribute('data-mx-cell') || '';
      var label = btn.getAttribute('data-mx-label') || '';
      if (matrixFilter && matrixFilter.stage === stage && matrixFilter.cell === cell) {
        matrixFilter = null;
      } else {
        matrixFilter = { stage: stage, cell: cell, label: label };
        setTab('hazop');
      }
      updateMatrixSelectionUI();
      applyFilters();
    });
  });

  matrixPillClear.addEventListener('click', function () {
    matrixFilter = null;
    updateMatrixSelectionUI();
    applyFilters();
  });

  [searchEl, nodeEl, riskEl, ownerEl, statusEl].forEach(function (el) {
    el.addEventListener('input', applyFilters);
    el.addEventListener('change', applyFilters);
  });

  clearBtn.addEventListener('click', function () {
    searchEl.value = '';
    nodeEl.value = '';
    riskEl.value = '';
    ownerEl.value = '';
    statusEl.value = '';
    matrixFilter = null;
    updateMatrixSelectionUI();
    applyFilters();
  });

  if (printBtn) {
    printBtn.addEventListener('click', function () { window.print(); });
  }

  applyFilters();
})();
</script>
</body>
</html>`;
}

// Turns a study into the pieces of a report: headings, paragraphs and tables, in
// order. It says nothing about pages or fonts (report-pages.ts does that), and it
// uses the same arithmetic as the screens, so the two cannot disagree.
import { ownText, layout, setupOf as hazopOf, stageOf } from './hazop';
import {
  causeOf,
  formatNumber,
  KEY,
  layerInput,
  notCounted,
  rowsOf,
  scientific,
  setupOf as lopaOf,
  sheetsOf,
  shortAnswer,
  silFor,
  sumOf,
  summarize,
  times,
  asChance,
  type LopaSetup,
} from './lopa';
import { shares, type Column } from './columns';
import { buildIndex, linkedItems, type Entries, type Entry, type Index, type ItemKind } from './model';
import { chipText, matrixOf, rankAt, ratingOf, textOn, type Level, type Matrix } from './risk';
import { detailsOf, fill, nodeKey, reportOf, wordsFor, type ReportSetup, type Section } from './report';
import {
  attachmentsOf,
  formatAttachmentsForReport,
  revalidationOf,
} from './revalidation';
import {
  buildAttendanceMatrix,
  PARKING_LOT_CATEGORY_LABELS,
  sessionsOf,
} from './session-log';
import { buildSceRegister } from './tags';

/** One paragraph inside a table cell. */
export type Run = { text: string; bold?: boolean; muted?: boolean; color?: string };
export type Cell = { runs: Run[]; fill?: string };
/** A `band` row is one cell across the whole table, naming what follows it. */
export type Row = { cells: Cell[]; band?: boolean };

export type Block =
  | { type: 'cover'; kicker: string; title: string; subtitle: string; facts: [string, string][]; text: string }
  | { type: 'contents'; title: string }
  | { type: 'heading'; text: string; level: 1 | 2 }
  | { type: 'text'; text: string; muted?: boolean; bold?: boolean }
  /** `widths` are shares of the page's width, adding up to 1 or less. */
  | { type: 'table'; widths: number[]; head?: string[]; rows: Row[] }
  /** Whatever follows starts on a fresh page. */
  | { type: 'page' };

type Study = {
  entries: Entries;
  index: Index;
  report: ReportSetup;
  matrix: Matrix;
  words: Record<string, string>;
  /** The nodes in the report, each with its number in the study. */
  nodes: { node: Entry; number: number }[];
  /** `1.2.1` for each cause in the report: node, deviation, cause. */
  refs: Map<string, string>;
  /** `S3` or `R2` for each safeguard and recommendation, in the order they first appear. */
  items: Map<string, { ref: string; item: Entry; causes: string[] }>;
  /** All LOPA sheets with their evaluated inputs and verdicts, computed once per build. */
  sheets: ReturnType<typeof summarize>;
};

const cell = (text: string, more: Omit<Run, 'text'> = {}): Cell => ({ runs: text ? [{ text, ...more }] : [] });
const filled = (color: string, text: string, bold = false): Cell => ({
  fill: color,
  runs: [{ text, color: textOn(color), bold }],
});

export function read(entries: Entries, studyTitle: string, today: string): Study {
  const index = buildIndex(entries);
  const report = reportOf(entries);
  const details = detailsOf(entries);
  const nodes = index.nodes
    .map((node, i) => ({ node, number: i + 1 }))
    .filter(({ node }) => details[nodeKey(node.id)] !== 'out');
  const refs = new Map<string, string>();
  const items: Study['items'] = new Map();
  const counts = { safeguard: 0, recommendation: 0 };
  const letter = { safeguard: 'S', recommendation: 'R' };
  for (const { node, number } of nodes) {
    index.childrenOf(node.id).forEach((deviation, d) => {
      index.childrenOf(deviation.id).forEach((cause, c) => {
        const ref = `${number}.${d + 1}.${c + 1}`;
        refs.set(cause.id, ref);
        for (const kind of ['safeguard', 'recommendation'] as ItemKind[]) {
          for (const { item } of linkedItems(entries, index, cause.id, kind)) {
            const known = items.get(item.id);
            if (known) known.causes.push(cause.id);
            else items.set(item.id, { ref: `${letter[kind]}${++counts[kind]}`, item, causes: [cause.id] });
          }
        }
      });
    });
  }
  const words = wordsFor(details, studyTitle, today);
  const sheets = summarize(entries, index);
  return { entries, index, report, matrix: matrixOf(entries), words, nodes, refs, items, sheets };
}

// ---- the sections ----

function cover(study: Study, section: Section): Block {
  const { words } = study;
  const facts: [string, string][] = [
    ['Client', words.client!],
    ['Site or unit', words.site!],
    ['Project number', words.project!],
    ['Revision', words.revision!],
    ['Date', words.date!],
    ['Facilitator', words.facilitator!],
    ['Scribe', words.scribe!],
    ['Team', words.team!],
  ];
  return {
    type: 'cover',
    kicker: fill(section.title, words),
    title: words.title!,
    subtitle: words.subtitle!,
    facts: facts.filter(([, value]) => value),
    text: fill(section.text, words),
  };
}

/** The grid as the team draws it, worst or most frequent at the top, then what each part means. */
function matrixBlocks(study: Study): Block[] {
  const { matrix } = study;
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse();
  const across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const label = (level: Level) => cell(`${level.code}  ${level.name}`, { bold: true });
  const rows: Row[] = down.map((row) => ({
    cells: [
      label(row),
      ...across.map((column) => {
        const rank = matrix.severityOnRows ? rankAt(matrix, column.id, row.id) : rankAt(matrix, row.id, column.id);
        return rank ? filled(rank.color, rank.name) : cell('');
      }),
    ],
  }));
  const corner = matrix.severityOnRows ? 'Severity / Frequency' : 'Frequency / Severity';
  const share = 1 / (across.length + 1.4);
  // The third column is only there when something has been written for it.
  const scale = (levels: Level[], extra: (level: Level) => string, head: string): Block => {
    const meant = levels.some((level) => extra(level));
    return {
      type: 'table',
      widths: meant ? [0.08, 0.2, 0.72] : [0.08, 0.2],
      head: ['Code', head, ...(meant ? ['What it means'] : [])],
      rows: levels.map((level) => ({
        cells: [cell(level.code, { bold: true }), cell(level.name), ...(meant ? [cell(extra(level))] : [])],
      })),
    };
  };
  const byCategory = (level: Level) =>
    [
      level.description,
      ...matrix.categories.map((c) => (level.byCategory[c.id] ? `${c.name}: ${level.byCategory[c.id]}` : '')),
    ]
      .filter(Boolean)
      .join('\n');
  return [
    {
      type: 'table',
      widths: [share * 1.4, ...across.map(() => share)],
      head: [corner, ...across.map((level) => `${level.code}  ${level.name}`)],
      rows,
    },
    {
      type: 'table',
      widths: [0.2, 0.8],
      head: ['Risk rank', 'What is required'],
      rows: [...matrix.risks].reverse().map((risk) => ({
        cells: [filled(risk.color, risk.name, true), cell(risk.action)],
      })),
    },
    scale(matrix.severities, byCategory, 'Severity'),
    scale(
      matrix.likelihoods,
      (level) =>
        [
          level.description,
          level.perYear === null
            ? ''
            : `About ${level.perYear < 0.01 ? scientific(level.perYear) : formatNumber(level.perYear)} per year`,
        ]
          .filter(Boolean)
          .join('\n'),
      'Frequency',
    ),
  ];
}

/** How many of everything, and how the causes fall across the ranks. */
function summaryBlocks(study: Study): Block[] {
  const { entries, index, matrix, nodes, refs, items, sheets } = study;
  const deviations = nodes.flatMap(({ node }) => index.childrenOf(node.id));
  const causes = [...refs.keys()].map((id) => entries.get(id)!);
  const count = (letter: string) => [...items.values()].filter((i) => i.ref.startsWith(letter)).length;
  const facts: [string, number | string][] = [
    ['Nodes', nodes.length],
    ['Deviations', deviations.length],
    ['Causes', causes.length],
    ['Safeguards', count('S')],
    ['Recommendations', count('R')],
    ['LOPA sheets', sheets.length],
  ];
  if (sheets.length) {
    const met = sheets.filter((s) => s.verdict.state === 'met').length;
    facts.push(['LOPA sheets that meet their target', `${met} of ${sheets.length}`]);
  }
  const worst = matrix.stages.map((stage) => causes.map((cause) => ratingOf(matrix, cause, stage.id).worst?.risk.id));
  const rankRows: Row[] = [...matrix.risks].reverse().map((risk) => ({
    cells: [
      filled(risk.color, risk.name, true),
      ...worst.map((stage) => cell(String(stage.filter((id) => id === risk.id).length))),
    ],
  }));
  rankRows.push({
    cells: [cell('Not rated'), ...worst.map((stage) => cell(String(stage.filter((id) => !id).length)))],
  });
  return [
    {
      type: 'table',
      widths: [0.3, 0.12],
      head: ['In this study', 'Number'],
      rows: facts.map(([name, value]) => ({ cells: [cell(name), cell(String(value))] })),
    },
    {
      type: 'table',
      widths: [0.3, ...matrix.stages.map(() => 0.16)],
      head: ['Causes by risk rank', ...matrix.stages.map((s) => s.name)],
      rows: rankRows,
    },
  ];
}

/** A cause's rating at one point, filled with the rank's colour. */
function ratingCell(study: Study, cause: Entry, stage: string): Cell {
  const { matrix } = study;
  const rating = ratingOf(matrix, cause, stage);
  const { worst, likelihood } = rating;
  if (!worst || !likelihood) {
    const missing = chipText(rating);
    return cell(missing === 'Matrix' ? '' : missing, { muted: true });
  }
  if (matrix.categories.length < 2) {
    return filled(worst.risk.color, `${worst.severity.code}${likelihood.code} ${worst.risk.name}`, true);
  }
  const lines = matrix.categories.flatMap((category) => {
    const severity = rating.severities[category.id];
    const rank = severity && rankAt(matrix, likelihood.id, severity.id);
    return rank ? [`${category.name}: ${severity.code}${likelihood.code} ${rank.name}`] : [];
  });
  return filled(worst.risk.color, lines.join('\n'), true);
}

/** The sheets started from each cause, as `LOPA 2: Meets target`. */
function sheetNotes(study: Study): Map<string, string[]> {
  const notes = new Map<string, string[]>();
  study.sheets.forEach(({ sheet, verdict }, i) => {
    const from = sheet.values[KEY.from] ?? '';
    notes.set(from, [...(notes.get(from) ?? []), `LOPA ${i + 1}: ${shortAnswer(verdict)}`]);
  });
  return notes;
}

/** The worksheet columns the report can show, in the team's order. */
export function reportColumns(entries: Entries): Column[] {
  return layout(hazopOf(entries), matrixOf(entries).stages).filter((column) => !column.hidden);
}

function hazopBlocks(study: Study): Block[] {
  const { entries, index, report, refs, items } = study;
  const columns = reportColumns(entries).filter((column) => !report.leftOutColumns.includes(column.id));
  const nodeFields = hazopOf(entries).nodeFields.filter((field) => !field.hidden);
  const notes = sheetNotes(study);
  const REF = 0.05;
  const widths = [REF, ...shares(columns).map((share) => (share / 100) * (1 - REF))];
  const itemRuns = (cause: Entry, kind: ItemKind): Run[] =>
    linkedItems(entries, index, cause.id, kind).map(({ item }) => ({
      text: `${items.get(item.id)!.ref}  ${item.text}`,
    }));
  const box = (column: Column, cause: Entry): Cell => {
    if (column.type === 'risk') return ratingCell(study, cause, stageOf(column));
    if (column.id === 'cause') {
      const extra = (notes.get(cause.id) ?? []).map((text) => ({ text, muted: true }));
      return { runs: [...cell(cause.text).runs, ...extra] };
    }
    if (column.id === 'consequence') return cell(cause.detail);
    if (column.id === 'safeguards') return { runs: itemRuns(cause, 'safeguard') };
    if (column.id === 'recommendations') return { runs: itemRuns(cause, 'recommendation') };
    return cell(ownText(column, cause));
  };

  return study.nodes.flatMap(({ node, number }): Block[] => {
    const facts = [
      node.detail && `Design intent: ${node.detail}`,
      ...nodeFields.map((field) => {
        const value = ownText(field, node);
        return value && `${field.name}: ${value}`;
      }),
    ].filter(Boolean);
    const rows: Row[] = index.childrenOf(node.id).flatMap((deviation, d): Row[] => {
      const causes = index.childrenOf(deviation.id);
      if (!causes.length && !report.emptyDeviations) return [];
      const name = `${number}.${d + 1}  ${deviation.text}`;
      const band: Row = {
        band: true,
        cells: [cell(causes.length ? name : `${name} (no causes recorded)`, { bold: true })],
      };
      return [
        band,
        ...causes.map((cause) => ({
          cells: [cell(refs.get(cause.id)!, { muted: true }), ...columns.map((column) => box(column, cause))],
        })),
      ];
    });
    return [
      { type: 'heading', level: 2, text: `Node ${number}: ${node.text}` },
      ...(facts.length ? [{ type: 'text', text: facts.join('\n') } as const] : []),
      rows.length
        ? { type: 'table', widths, head: ['Ref', ...columns.map((c) => c.name)], rows }
        : { type: 'text', text: 'No causes have been recorded for this node.', muted: true },
    ];
  });
}

/** How a LOPA number is written. Teams that work in risk reduction factors see 1 / PFD. */
function lopaWords(setup: LopaSetup) {
  const factor = setup.numbers === 'factor';
  const perYear = (value: number | null) => {
    if (value === null || !Number.isFinite(value)) return '';
    if (!factor) return `${scientific(value)} /yr`;
    return value > 0 ? `1 in ${times(1 / value).slice(0, -1)} years` : '';
  };
  const credit = (pfd: number) => {
    if (!Number.isFinite(pfd)) return '';
    if (!factor) return scientific(pfd);
    return pfd > 0 ? times(1 / pfd).slice(0, -1) : '';
  };
  return { factor, perYear, credit, column: factor ? 'Risk reduction factor' : 'PFD' };
}

function lopaBlocks(study: Study): Block[] {
  const { entries, index, matrix, refs, sheets } = study;
  const setup = lopaOf(entries);
  const { factor, perYear, credit, column } = lopaWords(setup);
  return sheets.flatMap(({ sheet, input, verdict }, i): Block[] => {
    const severity = matrix.severities.find((s) => s.id === sheet.values[KEY.severity]);
    const from = causeOf(entries, sheet);
    const ref = from?.cause && refs.get(from.cause.id);
    const sum = sumOf(input, setup);
    const facts: [string, string][] = [
      ['Consequence', sheet.detail],
      ['Severity', severity ? `${severity.code}  ${severity.name}` : ''],
      ['Initiating event', sheet.values[KEY.event] ?? ''],
      ['How often it happens', perYear(sum.frequency)],
      ['Target', perYear(input.target)],
      ['From the HAZOP', ref ? `Cause ${ref}` : ''],
      ...setup.columns.filter((c) => !c.hidden).map((c): [string, string] => [c.name, ownText(c, sheet)]),
    ];
    const modifiers = rowsOf(index, sheet.id, 'modifier');
    const layers = rowsOf(index, sheet.id, 'layer');
    const answer =
      verdict.state === 'met'
        ? `Target met. Mitigated frequency ${perYear(verdict.mitigated)}.`
        : verdict.state === 'short'
          ? `Gap: ${times(verdict.factor)} more risk reduction needed (${silFor(verdict.factor)}). ` +
            `Mitigated frequency ${perYear(verdict.mitigated)}.`
          : `Not finished: ${verdict.reason}.`;
    const blocks: Block[] = [
      { type: 'heading', level: 2, text: `LOPA ${i + 1}: ${sheet.text}` },
      {
        type: 'table',
        widths: [0.22, 0.58],
        rows: facts
          .filter(([, value]) => value)
          .map(([name, value]) => ({ cells: [cell(name, { bold: true }), cell(value)] })),
      },
    ];
    if (setup.showModifiers && modifiers.length) {
      blocks.push({
        type: 'table',
        widths: [0.62, 0.18],
        head: [setup.names.modifiers, 'Chance'],
        rows: modifiers.map((m) => ({ cells: [cell(m.text), cell(m.values[KEY.chance] ?? '')] })),
      });
    }
    blocks.push(
      layers.length
        ? {
            type: 'table',
            widths: [0.34, 0.14, 0.32, 0.2],
            head: [setup.names.layers, column, 'Checks passed', 'Counted'],
            rows: layers.map((layer) => {
              const given = layerInput(layer, setup);
              const why = notCounted(given, setup);
              const pfd = asChance(given.pfd);
              const passed = setup.checks.filter((c) => given.passed.includes(c.id)).map((c) => c.name);
              return {
                cells: [
                  cell(layer.text),
                  cell(pfd === null ? given.pfd : credit(pfd)),
                  cell(passed.join(', ')),
                  why ? cell(why, { muted: true }) : cell('Yes'),
                ],
              };
            }),
          }
        : { type: 'text', text: `No ${setup.names.layers.toLowerCase()} listed.`, muted: true },
    );
    blocks.push({ type: 'text', text: answer, bold: true });
    if (verdict.state !== 'incomplete') {
      for (const warning of verdict.warnings) blocks.push({ type: 'text', text: `Check: ${warning}.`, muted: true });
    }
    if (factor && sum.mitigated !== null) {
      blocks.push({ type: 'text', text: 'Risk reduction factors multiply: a higher number is better.', muted: true });
    }
    return blocks;
  });
}

/** The registers: each safeguard or recommendation once, with every cause that relies on it. */
function register(study: Study, letter: 'S' | 'R'): Block[] {
  const { entries, matrix, refs, items } = study;
  const mine = [...items.values()].filter((i) => i.ref.startsWith(letter));
  const word = letter === 'R' ? 'Recommendation' : 'Safeguard';
  if (!mine.length) return [{ type: 'text', text: `No ${word.toLowerCase()}s were recorded.`, muted: true }];
  const stage = matrix.stages[0]?.id ?? '';
  const worst = (causes: string[]) => {
    const ranks = causes.flatMap((id) => ratingOf(matrix, entries.get(id)!, stage).worst?.risk ?? []);
    return ranks.sort((a, b) => matrix.risks.indexOf(b) - matrix.risks.indexOf(a))[0];
  };
  return [
    {
      type: 'table',
      widths: letter === 'R' ? [0.06, 0.6, 0.2, 0.14] : [0.06, 0.7, 0.24],
      head: ['No.', word, 'For causes', ...(letter === 'R' ? ['Highest risk'] : [])],
      rows: mine.map(({ ref, item, causes }) => {
        const rank = worst(causes);
        const where = causes.map((id) => refs.get(id)).join(', ');
        const cells = [cell(ref, { bold: true }), cell(item.text), cell(where)];
        if (letter === 'R') cells.push(rank ? filled(rank.color, rank.name) : cell(''));
        return { cells };
      }),
    },
  ];
}

function signoff(study: Study): Block[] {
  const named = study.words.team!.split('\n').filter(Boolean);
  const names = [...named, ...Array<string>(Math.max(2, 6 - named.length)).fill('')];
  return [
    {
      type: 'table',
      widths: [0.34, 0.24, 0.28, 0.14],
      head: ['Name', 'Role', 'Signature', 'Date'],
      rows: names.map((name) => ({ cells: [cell(name || ' '), cell(''), cell(''), cell('')] })),
    },
  ];
}

const BODY: Partial<Record<Section['kind'], (study: Study) => Block[]>> = {
  matrix: matrixBlocks,
  summary: summaryBlocks,
  hazop: hazopBlocks,
  lopa: lopaBlocks,
  recommendations: (study) => register(study, 'R'),
  safeguards: (study) => register(study, 'S'),
  signoff,
};

// ---- v2.2 Report Appendices (shared by PDF/print and DOCX reports) ----

function attendanceMatrixBlocks(entries: Entries): Block[] {
  const sessionLog = sessionsOf(entries);
  if (!sessionLog.sessions.length) return [];
  const matrix = buildAttendanceMatrix(sessionLog, entries);

  const blocks: Block[] = [
    { type: 'page' },
    { type: 'heading', level: 1, text: `Team Attendance & Qualification Matrix (${matrix.standard})` },
    {
      type: 'text',
      muted: true,
      text:
        `Nodes Compliant: ${matrix.compliantNodes} of ${matrix.totalNodes}  |  ` +
        `Discipline Gaps: ${matrix.nonCompliantNodes}  |  ` +
        `Unreviewed: ${matrix.unreviewedNodes}  |  ` +
        `Required Disciplines: ${matrix.requiredDisciplines.join(', ')}`,
    },
  ];

  if (matrix.rows.length > 0) {
    blocks.push({
      type: 'table',
      widths: [0.2, 0.2, 0.16, 0.28, 0.16],
      head: ['Node', 'Sessions Reviewed', 'Disciplines Covered', 'Qualified Attendees', 'Status'],
      rows: matrix.rows.map((row) => {
        const sessionsText = row.sessions.length
          ? row.sessions.map((s) => `${s.label} (${s.date})`).join('; ')
          : 'Not stamped';
        const discText = row.disciplinesCovered.length ? row.disciplinesCovered.join(', ') : 'None';
        const attendeesText = row.attendees.length
          ? row.attendees
              .map((a) => {
                const creds = [a.discipline, a.qualifications].filter(Boolean).join(', ');
                return creds ? `${a.name} (${creds})` : a.name;
              })
              .join('; ')
          : '—';
        const statusCell: Cell = row.compliant
          ? { fill: '#dcfce7', runs: [{ text: 'Compliant', color: '#166534', bold: true }] }
          : row.unreviewed
            ? cell('Unreviewed', { muted: true })
            : {
                fill: '#fee2e2',
                runs: [{ text: `Missing ${row.missingRequiredDisciplines.join(', ')}`, color: '#991b1b', bold: true }],
              };
        return {
          cells: [
            cell(`Node ${row.nodeNumber}: ${row.nodeName}`, { bold: true }),
            cell(sessionsText),
            cell(discText),
            cell(attendeesText),
            statusCell,
          ],
        };
      }),
    });
  }

  if (matrix.allAttendees.length > 0) {
    blocks.push(
      { type: 'heading', level: 2, text: 'Team Qualifications Roster' },
      {
        type: 'table',
        widths: [0.22, 0.2, 0.15, 0.27, 0.16],
        head: ['Name', 'Role', 'Discipline', 'Qualifications / Credentials', 'Company'],
        rows: matrix.allAttendees.map((a) => ({
          cells: [
            cell(a.name, { bold: true }),
            cell(a.role || '—'),
            cell(a.discipline),
            cell(a.qualifications || '—'),
            cell(a.company || '—'),
          ],
        })),
      },
    );
  }

  return blocks;
}

function parkingLotBlocks(study: Study): Block[] {
  const sessionLog = sessionsOf(study.entries);
  if (!sessionLog.parkingLot.length) return [];

  const nodeMap = new Map<string, string>();
  study.index.nodes.forEach((n, i) => nodeMap.set(n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`));

  const openItems = sessionLog.parkingLot.filter((i) => !i.resolved);
  const openPsi = openItems.filter((i) => i.category === 'psi-gap');

  return [
    { type: 'page' },
    { type: 'heading', level: 1, text: 'Parking Lot & Process Safety Information (PSI) Gaps' },
    {
      type: 'text',
      muted: true,
      text:
        `Total Items: ${sessionLog.parkingLot.length} (${openItems.length} open, ` +
        `${sessionLog.parkingLot.length - openItems.length} resolved)  |  Open PSI Gaps: ${openPsi.length}`,
    },
    {
      type: 'table',
      widths: [0.13, 0.22, 0.29, 0.14, 0.12, 0.1],
      head: ['Category', 'Item', 'Detail', 'Linked Node', 'Owner', 'Status'],
      rows: sessionLog.parkingLot.map((item) => {
        const nodeLabel = item.nodeId ? (nodeMap.get(item.nodeId) ?? item.nodeId) : 'Study-wide';
        const categoryLabel = PARKING_LOT_CATEGORY_LABELS[item.category];
        const categoryCell: Cell =
          item.category === 'psi-gap' && !item.resolved
            ? { fill: '#fef3c7', runs: [{ text: categoryLabel, color: '#92400e', bold: true }] }
            : cell(categoryLabel, { bold: true });
        const statusCell: Cell = item.resolved
          ? { fill: '#dcfce7', runs: [{ text: 'Resolved', color: '#166534', bold: true }] }
          : { fill: '#fee2e2', runs: [{ text: 'Open', color: '#991b1b', bold: true }] };
        return {
          cells: [
            categoryCell,
            cell(item.title, { bold: true }),
            cell(item.detail || '—'),
            cell(nodeLabel),
            cell(item.owner || 'Unassigned'),
            statusCell,
          ],
        };
      }),
    },
  ];
}

function mocRegisterBlocks(study: Study): Block[] {
  const reval = revalidationOf(study.entries);
  if (!reval.mocs.length) return [];

  const nodeMap = new Map<string, string>();
  study.index.nodes.forEach((n, i) => nodeMap.set(n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`));

  const metaParts = [
    reval.meta.methodology ? `Methodology: ${reval.meta.methodology}` : '',
    reval.meta.regulatoryBasis ? `Basis: ${reval.meta.regulatoryBasis}` : '',
    reval.meta.baselineLabel ? `Baseline: ${reval.meta.baselineLabel}` : '',
    reval.meta.revalidationDate ? `Revalidation Date: ${reval.meta.revalidationDate}` : '',
  ].filter(Boolean);

  const blocks: Block[] = [
    { type: 'page' },
    { type: 'heading', level: 1, text: 'Management of Change (MOC) Register' },
  ];

  if (metaParts.length) {
    blocks.push({ type: 'text', muted: true, text: metaParts.join('  |  ') });
  }

  blocks.push({
    type: 'table',
    widths: [0.12, 0.2, 0.1, 0.16, 0.1, 0.1, 0.22],
    head: ['MOC #', 'Title', 'Date', 'Affected Nodes', 'Status', 'Reviewer', 'Summary'],
    rows: reval.mocs.map((moc) => {
      const linkedNames = moc.linkedNodeIds.map((id) => nodeMap.get(id) ?? id);
      const affectedParts = [...new Set([...linkedNames, ...(moc.affectedNodes ? [moc.affectedNodes] : [])])];
      const lowerStatus = moc.status.toLowerCase();
      const statusCell: Cell =
        lowerStatus === 'closed' || lowerStatus === 'implemented' || lowerStatus === 'approved'
          ? { fill: '#dcfce7', runs: [{ text: moc.status, color: '#166534', bold: true }] }
          : lowerStatus === 'open' || lowerStatus === 'in review'
            ? { fill: '#fef3c7', runs: [{ text: moc.status, color: '#92400e', bold: true }] }
            : cell(moc.status, { muted: true });
      return {
        cells: [
          cell(moc.mocNumber || '—', { bold: true }),
          cell(moc.title, { bold: true }),
          cell(moc.date || '—'),
          cell(affectedParts.join('; ') || '—'),
          statusCell,
          cell(moc.reviewer || '—'),
          cell(moc.summary || '—'),
        ],
      };
    }),
  });

  return blocks;
}

function sceRegisterBlocks(study: Study, hasStudyBody: boolean): Block[] {
  if (!hasStudyBody || !study.nodes.length) return [];
  const includedNodeIds = new Set(study.nodes.map((n) => n.node.id));
  const raw = buildSceRegister(study.entries, study.index);
  const rows = raw
    .map((entry) => ({
      ...entry,
      nodes: entry.nodes.filter((n) => includedNodeIds.has(n.nodeId)),
    }))
    .filter((entry) => entry.nodes.length > 0 || entry.lopaLayers.length > 0);
  if (!rows.length) return [];

  const lopaCredited = rows.filter((r) => r.lopaIplCount > 0).length;
  const totalWarnings = rows.reduce((sum, r) => sum + r.warningCount, 0);

  return [
    { type: 'page' },
    { type: 'heading', level: 1, text: 'Safety-Critical Equipment (SCE) Register' },
    {
      type: 'text',
      muted: true,
      text:
        `Total SCE Tags: ${rows.length}  |  Credited in LOPA: ${lopaCredited}  |  ` +
        `Independence Warnings: ${totalWarnings}`,
    },
    {
      type: 'table',
      widths: [0.12, 0.14, 0.16, 0.08, 0.1, 0.1, 0.3],
      head: ['Tag', 'Category', 'Nodes', 'SG / IPL', 'Lowest PFD', 'Max RRF / SIL', 'Suggested Performance Standard'],
      rows: rows.map((sce) => {
        const tagRuns: Run[] = [{ text: sce.tag, bold: true }];
        if (sce.inPid) tagRuns.push({ text: 'P&ID tagged', muted: true });
        if (sce.warningCount > 0) {
          tagRuns.push({
            text: `${sce.warningCount} independence warning${sce.warningCount === 1 ? '' : 's'}`,
            color: '#991b1b',
            bold: true,
          });
        }
        const nodesText = sce.nodes.map((n) => `N-${n.nodeNumber}: ${n.nodeName}`).join('; ') || '—';
        const rrfSil = [sce.maxRrf !== null ? times(sce.maxRrf) : '', sce.silBand ?? ''].filter(Boolean).join(' · ');
        return {
          cells: [
            { runs: tagRuns },
            cell(sce.category),
            cell(nodesText),
            cell(`${sce.safeguardCount} / ${sce.lopaIplCount}`),
            cell(sce.lowestPfd !== null ? scientific(sce.lowestPfd) : '—'),
            cell(rrfSil || '—'),
            cell(sce.performanceStandard),
          ],
        };
      }),
    },
  ];
}

function attachmentAppendixBlocks(entries: Entries): Block[] {
  const formatted = formatAttachmentsForReport(attachmentsOf(entries));
  if (!formatted.sections.length) return [];

  const blocks: Block[] = [];
  for (const sec of formatted.sections) {
    blocks.push(
      { type: 'page' },
      { type: 'heading', level: 1, text: `${sec.appendixLabel}: ${sec.title}` },
    );
    const meta = [sec.categoryLabel, sec.filename].filter(Boolean).join(' · ');
    if (meta) blocks.push({ type: 'text', muted: true, text: meta });
    if (sec.description) blocks.push({ type: 'text', text: sec.description });

    if (sec.table && sec.table.headers.length > 0) {
      const share = 1 / sec.table.headers.length;
      blocks.push({
        type: 'table',
        widths: sec.table.headers.map(() => share),
        head: sec.table.headers,
        rows: sec.table.rows.map((r) => ({ cells: r.map((val) => cell(val)) })),
      });
    } else if (sec.rawMarkdown) {
      blocks.push({ type: 'text', text: sec.rawMarkdown });
    } else if (sec.paragraphs && sec.paragraphs.length > 0) {
      for (const p of sec.paragraphs) {
        blocks.push({ type: 'text', text: p });
      }
    }
  }
  return blocks;
}

/** The whole report, as the sections are switched on and ordered. */
export function blocksOf(entries: Entries, studyTitle: string, today: string): Block[] {
  const study = read(entries, studyTitle, today);
  const blocks: Block[] = [];
  for (const section of study.report.sections) {
    if (!section.on) continue;
    if (section.kind === 'cover') {
      blocks.push(cover(study, section), { type: 'page' });
      continue;
    }
    if (section.kind === 'contents') {
      if (section.newPage) blocks.push({ type: 'page' });
      blocks.push({ type: 'contents', title: fill(section.title, study.words) });
      continue;
    }
    const text = fill(section.text, study.words);
    // A section of the team's own words with nothing written yet is left out, and so
    // is the LOPA section of a study that has no LOPA sheets.
    if (section.kind === 'text' && !text) continue;
    if (section.kind === 'lopa' && !sheetsOf(entries).length) continue;
    if (section.newPage) blocks.push({ type: 'page' });
    blocks.push({ type: 'heading', level: 1, text: fill(section.title, study.words) });
    if (text) blocks.push({ type: 'text', text });
    blocks.push(...(BODY[section.kind]?.(study) ?? []));
  }

  const hasStudyBody =
    blocks.length > 0 &&
    study.report.sections.some(
      (s) => s.on && (s.kind === 'hazop' || s.kind === 'lopa' || s.kind === 'summary' || s.kind === 'cover'),
    );

  blocks.push(
    ...attendanceMatrixBlocks(entries),
    ...parkingLotBlocks(study),
    ...mocRegisterBlocks(study),
    ...sceRegisterBlocks(study, hasStudyBody),
    ...attachmentAppendixBlocks(entries),
  );

  return blocks;
}

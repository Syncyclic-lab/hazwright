// Which report sections are ticked. A section with nothing in it starts unticked and ticks
// itself once it has something, until someone ticks or unticks it by hand.
import { CHECKLISTS_ID, checklistsOf } from '../checklists/checklists';
import { pidStudioOf } from '../pid/pid-studio';
import { mocsOf, priorItemsOf } from '../study/prior';
import type { Entries, Index } from '../study/model';
import type { ReportSetup, Section, SectionKind } from '../study/report';
import { savedSigners } from '../study/sign-off';
import { scopeOf } from '../study/study-details';
import { sessionsOf } from '../study/session-log';
import { bowtiesOf } from '../worksheets/bowtie';
import { methodActionsOf } from '../worksheets/method-actions';
import { methodologiesOf } from '../worksheets/methodologies';
import { buildSceRegister } from '../worksheets/tag-catalog';
import { baselineOf } from './baseline';
import { attachmentsOf } from './revalidation';

/** Sections that print nothing at all, not even their heading, while the study has nothing for them. */
export const DATA_DRIVEN_KINDS: ReadonlySet<SectionKind> = new Set<SectionKind>([
  'lopa', 'changes', 'attendance', 'parkinglot', 'moc', 'prior', 'sce', 'attachments', 'checklists', 'bowties', 'methodologies',
]);

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const plain = (n: number) => String(n);

/** For each kind that can be empty: how much the study has for it, and how to say that. */
const CONTENT: Partial<Record<SectionKind, { count: (entries: Entries, index: Index) => number; say: (n: number) => string }>> = {
  hazop: { count: (_, index) => index.nodes.length, say: (n) => plural(n, 'node') },
  lopa: {
    count: (entries) => {
      let sheets = 0;
      for (const e of entries.values()) if (e.kind === 'lopa') sheets++;
      return sheets;
    },
    say: plain,
  },
  recommendations: { count: (entries, index) => index.items.recommendation.length + methodActionsOf(entries).length, say: plain },
  safeguards: { count: (_, index) => index.items.safeguard.length, say: plain },
  changes: { count: (entries) => baselineOf(entries)?.rowCount ?? 0, say: (n) => plural(n, 'row') },
  attendance: { count: (entries) => sessionsOf(entries).sessions.length, say: plain },
  parkinglot: { count: (entries) => sessionsOf(entries).parkingLot.length, say: plain },
  moc: { count: (entries) => mocsOf(entries).length, say: plain },
  prior: { count: (entries) => priorItemsOf(entries).length, say: plain },
  sce: { count: (entries, index) => buildSceRegister(entries, index).length, say: plain },
  attachments: { count: (entries) => attachmentsOf(entries).attachments.filter((a) => a.includeInReport).length, say: (n) => plural(n, 'file') },
  checklists: { count: (entries) => (entries.has(CHECKLISTS_ID) ? checklistsOf(entries).checklists.length : 0), say: plain },
  bowties: { count: (entries) => bowtiesOf(entries).diagrams.length, say: plain },
  methodologies: { count: (entries) => methodologiesOf(entries).assessments.length, say: plain },
  pid: { count: (entries) => pidStudioOf(entries).documents.length, say: plain },
};

export type SectionState = { on: boolean; empty: boolean; badge: string };

/** A layout saved before this was kept does not say. Ticking itself is then safe only where an empty section prints nothing. */
const isAuto = (section: Section) => section.auto ?? DATA_DRIVEN_KINDS.has(section.kind);

/** A text section about the scope, such as "Scope and objectives" or "1. Scope". */
const isScope = (section: Section) => section.kind === 'text' && /^[\d.\s]*(study |project )?scope\b/i.test(section.title);
/** The words a section prints: its own, or the scope from Prep in a scope section that has none. */
export const sectionWords = (section: Section, entries: Entries): string =>
  section.text.trim() || !isScope(section) ? section.text : scopeOf(entries);

export function sectionState(section: Section, entries: Entries, index: Index): SectionState {
  const content = CONTENT[section.kind], n = content?.count(entries, index) ?? 0;
  const none = content ? n === 0 : section.kind === 'text' && !sectionWords(section, entries).trim();
  if (section.kind === 'signoff') {
    // It starts unticked with a blank table in it, and ticks itself once someone has decided.
    const decided = savedSigners(entries).filter((s) => s.decision !== 'notYet').length;
    return { on: section.on || (section.auto === true && decided > 0), empty: false, badge: decided ? plural(decided, 'decision') : '' };
  }
  const badge = none ? 'Empty' : (content?.say(n) ?? '');
  // Words typed into a section are something to print, even with no data under them.
  return { on: section.on && !(none && !section.text.trim() && isAuto(section)), empty: none, badge };
}

/** The layout with each section ticked as it stands now. What is printed goes by this. */
export const settledReport = (report: ReportSetup, entries: Entries, index: Index): ReportSetup => ({
  ...report,
  sections: report.sections.map((s) => (s.on || s.kind === 'signoff' ? { ...s, on: sectionState(s, entries, index).on } : s)),
});

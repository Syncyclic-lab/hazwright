// The team's PDF report layout, as the screen reads it. Pure logic, so it is easy to test.
// The shapes match crates/hazwright-core/src/report.rs, which alone saves them.
import type { Entries, Entry } from './model';

export type Paper = 'letter' | 'a4';
export type Orientation = 'inherit' | 'portrait' | 'landscape';
export type TextAlign = 'left' | 'center' | 'right';
export type SectionDepth = 'full' | 'summary';
export type SectionKind =
  | 'cover'
  | 'contents'
  | 'text'
  | 'table'
  | 'pid'
  | 'pagebreak'
  | 'matrix'
  | 'summary'
  | 'hazop'
  | 'lopa'
  | 'recommendations'
  | 'safeguards'
  | 'signoff'
  | 'changes'
  | 'attendance'
  | 'parkinglot'
  | 'moc'
  | 'prior'
  | 'sce'
  | 'attachments'
  | 'checklists'
  | 'bowties'
  | 'methodologies';

export const isRepeatableSection = (kind: SectionKind): boolean =>
  kind === 'text' || kind === 'table' || kind === 'pid' || kind === 'pagebreak';

export const APPENDIX_SECTIONS: readonly Section[] = [
  { id: 'changes', kind: 'changes', title: 'Changes since last study', text: '', on: true, newPage: true },
  { id: 'attendance', kind: 'attendance', title: 'Team Attendance & Qualification Matrix', text: '', on: true, newPage: true },
  { id: 'parkinglot', kind: 'parkinglot', title: 'Parking Lot & PSI Gaps', text: '', on: true, newPage: true },
  { id: 'moc', kind: 'moc', title: 'Management of Change (MOC) Register', text: '', on: true, newPage: true },
  { id: 'prior', kind: 'prior', title: 'Prior Recommendations and Incidents', text: '', on: true, newPage: true },
  { id: 'sce', kind: 'sce', title: 'Safety-Critical Equipment (SCE) Register', text: '', on: true, newPage: true },
  { id: 'attachments', kind: 'attachments', title: 'Attachments & Appendices', text: '', on: true, newPage: true },
  { id: 'checklists', kind: 'checklists', title: 'Compliance Checklists', text: '', on: true, newPage: true },
  { id: 'bowties', kind: 'bowties', title: 'Bowtie Analyses', text: '', on: true, newPage: true },
  { id: 'methodologies', kind: 'methodologies', title: 'Risk Assessments', text: '', on: true, newPage: true },
];

export type Section = {
  id: string;
  kind: SectionKind;
  title: string;
  text: string;
  on: boolean;
  /** True until someone ticks or unticks it: see `reports/section-state.ts`. Left out by older layouts. */
  auto?: boolean;
  newPage: boolean;
  orientation?: Orientation;
  align?: TextAlign;
  pidDocId?: string;
  pidPage?: number;
  /** Only for `changes`: everything, or the counts alone. */
  depth?: SectionDepth;
  /** Only the P&ID pages that carry marks or pins, when no one page is chosen. */
  pidMarkedOnly?: boolean;
};
/** Millimetres. */
export type Margins = { top: number; bottom: number; left: number; right: number };

export type ReportSetup = {
  paper: Paper;
  landscape: boolean;
  margins: Margins;
  accent: string;
  header: string;
  footer: string;
  pageNumbers: boolean;
  emptyDeviations: boolean;
  sections: Section[];
  leftOutColumns: string[];
  logo: string;
  letterhead: string;
};

export type Picture = { name: string; mime: string; data: string };
export type Slot = 'logo' | 'letterhead';
export type ReportOption =
  | 'paper'
  | 'landscape'
  | 'marginTop'
  | 'marginBottom'
  | 'marginLeft'
  | 'marginRight'
  | 'accent'
  | 'header'
  | 'footer'
  | 'pageNumbers'
  | 'emptyDeviations';
export type SectionField = 'title' | 'text' | 'on' | 'newPage' | 'orientation' | 'align' | 'pidDocId' | 'pidPage' | 'depth';

export type ReportEdit =
  | { change: 'set'; option: ReportOption; value: string }
  | { change: 'setSection'; id: string; field: SectionField; value: string }
  | { change: 'addSection' }
  | {
      change: 'addBlock';
      kind: SectionKind;
      title?: string;
      after?: string | null;
      orientation?: Orientation;
      pidDocId?: string;
      pidPage?: number;
    }
  | { change: 'removeSection'; id: string }
  | { change: 'moveSection'; id: string; to: number }
  | { change: 'column'; id: string; on: boolean }
  | { change: 'picture'; slot: Slot; picture: Picture | null }
  | { change: 'detail'; key: string; value: string }
  | { change: 'replace'; setup: ReportSetup; pictures: Record<string, Picture> };

export const REPORT_ID = 'setup:report';
export const DETAILS_ID = 'setup:report-details';

/** Only covers the moment before a study has loaded: every study holds a layout. */
export const EMPTY: ReportSetup = {
  paper: 'letter',
  landscape: true,
  margins: { top: 18, bottom: 18, left: 14, right: 14 },
  accent: '#0f6cbd',
  header: '',
  footer: '',
  pageNumbers: true,
  emptyDeviations: true,
  sections: [],
  leftOutColumns: [],
  logo: '',
  letterhead: '',
};

function parsed<T>(entry: Entry | undefined, fallback: T): T {
  if (!entry) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(entry.detail) as Partial<T>) };
  } catch {
    return fallback;
  }
}

export function reportOf(entries: Entries): ReportSetup {
  const setup = parsed(entries.get(REPORT_ID), EMPTY);
  if (!setup.sections.length) return setup;
  const existing = new Set(setup.sections.map((s) => s.kind));
  const missing = APPENDIX_SECTIONS.filter((s) => !existing.has(s.kind));
  return missing.length ? { ...setup, sections: [...setup.sections, ...missing] } : setup;
}
export const detailsOf = (entries: Entries): Record<string, string> => parsed(entries.get(DETAILS_ID), {});

export function pictureOf(entries: Entries, id: string): Picture | undefined {
  const entry = entries.get(id);
  if (!entry) return undefined;
  try {
    return JSON.parse(entry.detail) as Picture;
  } catch {
    return undefined;
  }
}

/** What is asked about the cover of this study. Any of them can be left blank. */
export const DETAIL_FIELDS: { key: string; label: string; long?: boolean }[] = [
  { key: 'title', label: 'Study title' },
  { key: 'subtitle', label: 'Subtitle' },
  { key: 'client', label: 'Client' },
  { key: 'site', label: 'Site or unit' },
  { key: 'facility', label: 'Facility' },
  { key: 'project', label: 'Project number' },
  { key: 'revision', label: 'Revision' },
  { key: 'date', label: 'Date' },
  { key: 'facilitator', label: 'Facilitator' },
  { key: 'scribe', label: 'Scribe' },
  { key: 'team', label: 'Team members, one on each line', long: true },
];

export const nodeKey = (node: string) => `node:${node}`;
/** Holds 'out' when the team leaves an equipment tag out of the SCE register. */
export const sceTagKey = (tag: string) => `sce:${tag}`;

/** Puts some nodes or tags in the report, or leaves them out: the edits for one step. */
export const includeEdits = (keys: string[], on: boolean): ReportEdit[] =>
  keys.map((key) => ({ change: 'detail', key, value: on ? '' : 'out' }));

/**
 * The words that can stand in a header, footer or section, as in `{{client}}`.
 * A blank title is the study's own name, and a blank date is today.
 */
export function wordsFor(details: Record<string, string>, studyTitle: string, today: string): Record<string, string> {
  const words: Record<string, string> = {};
  for (const { key } of DETAIL_FIELDS) words[key] = details[key] ?? '';
  words.title ||= studyTitle;
  words.date ||= today;
  return words;
}

/** Puts the words in. A name we do not know is left as it was typed. */
export const fill = (text: string, words: Record<string, string>): string =>
  text.replace(/\{\{\s*([a-z]+)\s*\}\}/gi, (whole, name: string) => words[name.toLowerCase()] ?? whole);

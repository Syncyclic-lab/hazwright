// The two lists on the start screen: studies opened on this computer, and setup files
// kept as templates. They belong to this computer, so they are kept in the browser's
// storage and not inside any study. If that storage is lost, the lists are empty and
// every file is still where it was.
import { summarize } from './lopa';
import type { Entries, Index } from './model';
import { isComplete, keptProgress, keptSentence, type KeptCount } from './progress';

/** How far a study had got when it was last open here. */
export type Tally = {
  nodes: number;
  sheets: number;
  met: number;
  short: number;
  /** Sheets whose independence has to be checked. */
  check?: number;
  /** Missing in what older versions kept. */
  progress?: KeptCount;
};
export type Recent = Tally & { path: string; typing: boolean };
export type Template = { path: string };
export type Health = { label: string; tone: 'warn' | 'success' | 'info' };

/** Enough for a busy facilitator, and short enough to read at a glance. */
const MOST = 12;

// ---- Plain logic, tested in recent.test.ts ----

export const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

export const folderOf = (path: string) => path.slice(0, path.length - fileName(path).length).replace(/(?<=.)[\\/]$/, '');

/** Windows takes no notice of capitals or of which way a slash leans. */
const samePath = (a: string, b: string) => {
  const plain = (path: string) => (/^[a-z]:|^\\\\/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path);
  return plain(a) === plain(b);
};

export const without = <T extends { path: string }>(list: T[], path: string) =>
  list.filter((other) => !samePath(other.path, path));

/** The item moved to the top, listed once. */
export const withFirst = <T extends { path: string }>(list: T[], item: T, most = MOST) =>
  [item, ...without(list, item.path)].slice(0, most);

export function tally(entries: Entries, index: Index): Tally {
  const sheets = summarize(entries, index);
  const count = (state: string) => sheets.filter((s) => s.verdict.state === state).length;
  return { nodes: index.nodes.length, sheets: sheets.length, met: count('met'), short: count('short'), check: count('check'), progress: keptProgress(entries, index) };
}

/** Everything that was started is done: each deviation, or each row, and each LOPA sheet. */
export const isFinished = ({ nodes, sheets, met, progress }: Tally): boolean =>
  nodes + sheets > 0 && met === sheets && (nodes === 0 || (progress !== undefined && isComplete(progress)));

/** The badge beside a study. A gap matters most. There is none when it is not known how far the study got. */
export function health(study: Tally): Health | null {
  const { nodes, sheets, short, progress } = study;
  if (short) return { label: `${short} LOPA ${short === 1 ? 'gap' : 'gaps'}`, tone: 'warn' };
  if (isFinished(study)) return { label: 'All done', tone: 'success' };
  if (!sheets && !nodes) return null;
  return nodes && !progress ? null : { label: 'In progress', tone: 'info' };
}

/** "2 of 18 deviations done · LOPA 1 of 1 met". The nodes are counted where progress is not. */
export function howFar({ nodes, sheets, met, progress }: Tally): string {
  const words: string[] = [];
  if (progress?.unit && progress.total) words.push(keptSentence(progress));
  else if (nodes) words.push(`${nodes} ${nodes === 1 ? 'node' : 'nodes'}`);
  if (sheets) words.push(`LOPA ${met} of ${sheets} met`);
  return words.join(' · ');
}

/** What to do with files dropped on the window: at most one study, and any setup files. */
export function sortDropped(paths: string[]) {
  const ending = (end: string) => paths.filter((path) => path.toLowerCase().endsWith(end));
  return { file: ending('.hazw')[0], setups: ending('.hazsetup') };
}

/** Whether a safety copy of typing (see App.tsx) holds any words. */
export function hasWords(draft: string | null): boolean {
  try {
    return Boolean(draft && JSON.parse(draft).text);
  } catch {
    return false;
  }
}

/** Reads a stored list. Anything damaged is dropped, never an error. */
export function parseList<T extends { path: string }>(stored: string | null): T[] {
  try {
    const list: unknown = JSON.parse(stored ?? '[]');
    return Array.isArray(list) ? list.filter((item): item is T => typeof item?.path === 'string') : [];
  } catch {
    return [];
  }
}

// ---- Keeping the lists ----

const RECENT = 'hazwright.recent';
const TEMPLATES = 'hazwright.templates';
/** Sent on the window whenever a list changes, so the start screen can redraw. */
export const CHANGED = 'hazwright-lists';

function keep(key: string, list: unknown[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    return; // storage is full or switched off: the lists are only a convenience
  }
  window.dispatchEvent(new Event(CHANGED));
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export const recentStudies = () => parseList<Recent>(readStored(RECENT));
export const templates = () => parseList<Template>(readStored(TEMPLATES));

/** The study that is open, and whether it holds unfinished typing. */
let current = { path: '', typing: false };

export function noteOpened(path: string, typing: boolean) {
  current = { path, typing };
}

export function noteTyping(typing: boolean) {
  if (current.typing === typing) return;
  current.typing = typing;
  keep(RECENT, recentStudies().map((r) => (samePath(r.path, current.path) ? { ...r, typing } : r)));
}

export function remember(path: string, counts: Tally) {
  const typing = samePath(path, current.path) && current.typing;
  keep(RECENT, withFirst(recentStudies(), { path, typing, ...counts }));
}

export const forget = (path: string) => keep(RECENT, without(recentStudies(), path));
export const addTemplate = (path: string) => keep(TEMPLATES, withFirst(templates(), { path }));
export const removeTemplate = (path: string) => keep(TEMPLATES, without(templates(), path));

// What the study tree shows: each node with its deviations and how far it has got,
// narrowed by what is typed in the filter box. Pure logic, so it is easy to test.
import type { Entry, Index } from '../study/model';
import { BY_CAUSES, progressOf, type Count, type Measure } from '../study/progress';

/** A number the team typed at the start of a node's name, such as "1. " or "2) ". */
export const LEADING_NUM_RE = /^\d+[.)]\s/;

/** The node's name on its own, for headings that already show the node's number. */
export const withoutLeadingNumber = (name: string) => name.trim().replace(LEADING_NUM_RE, '').trim();

export type Branch = {
  node: Entry;
  /** Where the node comes in the whole study, so filtering never renumbers it. */
  number: number;
  /** The deviations to list: all of them, or those the filter found. */
  deviations: Entry[];
  /** How far the whole node has got, whatever the filter found. */
  progress: Count;
};

/**
 * Every typed word must appear in the node's name and the deviation's name taken
 * together. So "reactor" lists a whole node, and "reactor pressure" one line of it.
 */
export function studyTree(index: Index, filter: string, measure: Measure = BY_CAUSES): Branch[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (name: string) => words.every((word) => name.toLowerCase().includes(word));

  return index.nodes.flatMap((node, i) => {
    const all = index.childrenOf(node.id);
    const deviations = all.filter((d) => matches(`${node.text} ${d.text}`));
    if (!deviations.length && !matches(node.text)) return [];
    return [{ node, number: i + 1, deviations, progress: progressOf(index, all, measure) }];
  });
}

/** The tally at the top of the tree, over the whole study. */
export const studyProgress = (index: Index, measure: Measure = BY_CAUSES): Count =>
  progressOf(index, index.nodes.flatMap((node) => index.childrenOf(node.id)), measure);

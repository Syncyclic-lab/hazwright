// Where a recommendation belongs. Most hang on a cause, through a link. One can also belong to
// the whole study or to a node, with no link: `rec.level` on the item says so (see
// `Action::AddRecommendation` in Rust), and it then outlives any link with the same wording.
import type { Action } from './api';
import { newId } from './columns';
import { buildIndex, sameWording, type Entries, type Entry, type Index } from './model';
import { locate } from './study-walk';

export const REC_KEY = { level: 'rec.level', node: 'rec.node', deviation: 'rec.deviation', source: 'rec.source', sourceId: 'rec.sourceId' } as const;
const OWN_KEYS: ReadonlySet<string> = new Set(Object.values(REC_KEY));
/** Written by the program to remember where an item belongs: never shown as a column of its own. */
export const isPlaceKey = (key: string): boolean => OWN_KEYS.has(key);

export const STUDY_LEVEL = 'Study-level';

/** Belongs to the study or to a node, whether or not a cause also links to it. */
export const isPlaced = (rec: Entry): boolean => Boolean(rec.values[REC_KEY.level]);

/** `label` stands where a cause number would. A node that was deleted leaves it on the study. */
export type Place = { nodeId: string; nodeName: string; deviationId: string; label: string };

export function placeOf(entries: Entries, index: Index, rec: Entry): Place {
  const number = rec.values[REC_KEY.level] === 'node' ? index.nodes.findIndex((n) => n.id === rec.values[REC_KEY.node]) + 1 : 0;
  if (!number) return { nodeId: '', nodeName: '', deviationId: '', label: STUDY_LEVEL };
  const node = index.nodes[number - 1]!, nodeName = node.text || `Node ${number}`;
  const dev = entries.get(rec.values[REC_KEY.deviation] ?? ''), deviation = dev?.parent === node.id ? dev : undefined;
  return { nodeId: node.id, nodeName, deviationId: deviation?.id ?? '', label: `Node ${number}: ${nodeName}${deviation?.text ? `, ${deviation.text}` : ''}` };
}

/** Every one that belongs to the study or a node, in the order they were written. */
export const placedRecommendations = (index: Index): Entry[] =>
  index.items.recommendation.filter(isPlaced).sort((a, b) => a.position - b.position);

// ---- Promoting: a checklist gap or a parked note becomes a recommendation -------------------

export const NEW_CAUSE = '__new__';
/** Where the Promote box puts it. No node is the whole study; no cause is the node itself. */
export type PromoteChoice = { nodeId: string; deviationId: string; /** A scenario, NEW_CAUSE or none. */ causeId: string; newCause: string };
export const ON_STUDY: PromoteChoice = { nodeId: '', deviationId: '', causeId: '', newCause: '' };

const linksTo = (entries: Entries, itemId: string) => [...entries.values()].filter((e) => e.kind === 'link' && e.item === itemId);
const recommendation = (entries: Entries, id: string | undefined) => {
  const rec = id ? entries.get(id) : undefined;
  return rec?.kind === 'recommendation' ? rec : undefined;
};

/** Where an item promoted earlier is now. Null when it is gone. `canMove` is false when several places use it. */
export function promotedNow(entries: Entries, itemId: string | undefined): { text: string; label: string; canMove: boolean } | null {
  const rec = recommendation(entries, itemId);
  if (!rec) return null;
  const places = linksTo(entries, rec.id).flatMap((l) => {
    const at = l.parent ? locate(entries, l.parent) : null;
    return at ? [`${at.node.text || 'Unnamed node'}, ${at.deviation.text || 'unnamed deviation'}, ${at.cause.text || 'no cause written'}`] : [];
  });
  if (isPlaced(rec) || !places.length) places.unshift(placeOf(entries, buildIndex(entries), rec).label);
  return { text: rec.text, label: places.length > 1 ? `${places.length} places` : places[0]!, canMove: places.length === 1 };
}

export const canPromote = (text: string, where: PromoteChoice | null): boolean =>
  Boolean(text.trim()) && (where?.causeId !== NEW_CAUSE || Boolean(where.newCause.trim()));

/**
 * The actions that promote `text`, and the id the recommendation will have. With `itemId`, that
 * item is reworded and moved and no second one is made; `where: null` leaves it where it is.
 */
export function promoteActions(
  entries: Entries,
  p: { text: string; where: PromoteChoice | null; itemId?: string; values?: Record<string, string> },
): { itemId: string; actions: Action[] } {
  const text = p.text.trim(), was = recommendation(entries, p.itemId), actions: Action[] = [];
  const twin = buildIndex(entries).items.recommendation.find((r) => r.id !== was?.id && sameWording(r.text, text));
  const itemId = twin?.id ?? was?.id ?? newId();
  if (was && text !== was.text) actions.push({ do: 'editItem', link: was.id, text, everywhere: true });
  const where = p.where ?? (was ? null : ON_STUDY);
  if (!where) return { itemId, actions };

  const level: Record<string, string> = where.causeId
    ? { [REC_KEY.level]: '', [REC_KEY.node]: '', [REC_KEY.deviation]: '' }
    : { [REC_KEY.level]: where.nodeId ? 'node' : 'study', [REC_KEY.node]: where.nodeId, [REC_KEY.deviation]: where.deviationId };
  if (where.causeId === NEW_CAUSE) {
    actions.push({
      do: 'addScenario', deviation: where.deviationId, after: null, cause: where.newCause.trim(),
      items: [{ kind: 'recommendation', text, values: p.values, id: itemId }],
    });
  } else if (where.causeId) {
    // Made on the study first, because only then can its id be given, and taken off it below.
    if (!was && !twin) actions.push({ do: 'addRecommendation', text, values: p.values, id: itemId });
    actions.push({ do: 'addItem', scenario: where.causeId, kind: 'recommendation', text });
    if (!was && !twin) actions.push({ do: 'setValues', id: itemId, values: level });
  } else if (!was) {
    actions.push({ do: 'addRecommendation', text, values: { ...p.values, ...level }, id: itemId });
  }
  if (was) {
    actions.push({ do: 'setValues', id: itemId, values: level });
    // Where the twin already hangs on the same cause, rewording has removed the old link.
    const kept = new Set([where.causeId, ...(twin ? linksTo(entries, twin.id).map((l) => l.parent) : [])]);
    for (const l of linksTo(entries, was.id)) if (!kept.has(l.parent)) actions.push({ do: 'delete', id: l.id });
  }
  return { itemId, actions };
}

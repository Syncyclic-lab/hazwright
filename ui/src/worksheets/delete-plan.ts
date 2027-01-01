// What a delete removes, in words, and whether to ask before doing it.
import type { Action } from '../study/api';
import { buildIndex, causeCountLabel, type Entries, type Entry } from '../study/model';
import { planBulkDelete } from './bulk';
import { computeDeleteImpact } from './sheet-model';

export type DeletePlan = {
  ask: boolean;
  action: Action;
  primaryText: string;
  title: string;
  summary: string;
  deletedMessage: string;
  lopaSheets: string[];
};

const unlinked = (sheets: string[]) =>
  sheets.length ? ` (${sheets.length} LOPA ${sheets.length === 1 ? 'sheet' : 'sheets'} unlinked)` : '';

const quoted = (kind: string, text: string) =>
  text ? `${kind} “${text.slice(0, 60)}${text.length > 60 ? '…' : ''}”` : kind;

/** For a node, a deviation, a cause or a consequence. */
export function planDelete(entries: Entries, target: Entry): DeletePlan {
  const impact = computeDeleteImpact(entries, buildIndex(entries), [target.id]);
  const { causeCount, consequenceCount, lopaSheets } = impact;
  const lopaNote = unlinked(lopaSheets);
  const plan = { action: { do: 'delete', id: target.id } as Action, primaryText: 'Delete', lopaSheets };

  if (target.kind === 'scenario') {
    const label = quoted('Consequence', target.detail.trim());
    return { ...plan, ask: false, title: '', summary: '', deletedMessage: `${label} deleted${lopaNote}.` };
  }

  if (target.kind === 'cause') {
    const label = quoted('Cause', target.text.trim());
    const count = `${consequenceCount} ${consequenceCount === 1 ? 'consequence' : 'consequences'}`;
    const several = consequenceCount > 1;
    return {
      ...plan,
      ask: several || lopaSheets.length > 0,
      primaryText: 'Delete cause',
      title: several ? `Delete cause (${count})?` : 'Delete cause?',
      summary: `This removes ${label} and its ${count}. You can restore it with Undo.`,
      deletedMessage: `${label} deleted${several ? ` (${count})` : ''}${lopaNote}.`,
    };
  }

  const label = target.text.trim() || (target.kind === 'node' ? 'Unnamed node' : 'Unnamed deviation');
  const count = causeCountLabel(causeCount, consequenceCount);
  return {
    ...plan,
    ask: causeCount > 0 || lopaSheets.length > 0,
    title: causeCount > 0 ? `Delete ${label} (${count})?` : `Delete ${label}?`,
    summary: `This removes ${label} and its ${count}. You can restore it with Undo.`,
    deletedMessage: causeCount > 0 ? `${label} deleted (${count})${lopaNote}.` : `${label} deleted.`,
  };
}

/** For the rows ticked on the worksheet. */
export function planBulkDeletion(entries: Entries, ids: string[], orderedCauseIds: string[]): DeletePlan | null {
  const actions = planBulkDelete(orderedCauseIds, ids);
  if (!actions.length) return null;
  const impact = computeDeleteImpact(entries, buildIndex(entries), ids);
  const count = causeCountLabel(impact.causeCount, impact.consequenceCount);
  return {
    ask: true,
    action: actions.length === 1 ? actions[0]! : { do: 'batch', label: 'delete selected causes', actions },
    primaryText: 'Delete',
    title: `Delete ${count}?`,
    summary: `This removes ${count}. You can restore them with Undo.`,
    deletedMessage: `Deleted ${count}${unlinked(impact.lopaSheets)}.`,
    lopaSheets: impact.lopaSheets,
  };
}

// Shows which rows share a cause before they are combined.
import { useMemo } from 'react';
import type { Action } from '../study/api';
import type { Entries, Entry, Index } from '../study/model';
import { Button, Dialog } from '../shared/ui';
import { buildMergeAction, planDuplicateCauseMerges } from './sheet-model';

export type MergeScope = 'deviation' | 'study';

export function MergeDuplicatesDialog({ scope, entries, index, deviation, onScope, onMerge, onClose }: {
  scope: MergeScope;
  entries: Entries;
  index: Index;
  deviation?: Entry;
  onScope: (scope: MergeScope) => void;
  onMerge: (action: Action, note: string) => void;
  onClose: () => void;
}) {
  const groups = useMemo(
    () => planDuplicateCauseMerges(
      index,
      entries,
      scope === 'deviation' && deviation ? { kind: 'deviation', deviationId: deviation.id } : { kind: 'study' },
    ),
    [scope, entries, index, deviation],
  );
  const rows = groups.reduce((sum, g) => sum + g.mergedCount, 0);

  const merge = () => {
    const action = buildMergeAction(groups);
    onClose();
    if (action) onMerge(action, `Merged ${rows} duplicate ${rows === 1 ? 'row' : 'rows'} into ${groups.length} ${groups.length === 1 ? 'cause' : 'causes'}.`);
  };

  return (
    <Dialog
      title="Merge rows with the same cause"
      primaryText="Merge"
      secondaryText="Cancel"
      primaryDisabled={groups.length === 0}
      onPrimary={merge}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className="merge-preview">
        {deviation && (
          <div className="merge-scope" role="group" aria-label="Merge scope">
            <Button kind={scope === 'deviation' ? 'primary' : 'subtle'} onClick={() => onScope('deviation')}>
              This deviation
            </Button>
            <Button kind={scope === 'study' ? 'primary' : 'subtle'} onClick={() => onScope('study')}>
              Whole study
            </Button>
          </div>
        )}
        {groups.length === 0 ? (
          <p>
            No duplicate causes found in {scope === 'deviation' ? 'this deviation' : 'this study'}.
          </p>
        ) : (
          <>
            <p>
              {rows} duplicate {rows === 1 ? 'row' : 'rows'} will be combined into{' '}
              {groups.length} {groups.length === 1 ? 'cause' : 'causes'} as sub-rows. One Undo restores all of them.
            </p>
            {groups.map((g) => (
              <div className="merge-group" key={g.into.id}>
                <header>
                  <strong>{g.causeText}</strong>
                  <span className="merge-loc">
                    {scope === 'study' ? `${g.nodeName} › ${g.deviationName} · ` : ''}
                    {g.from.length + 1} rows into 1 cause ({g.consequences.length} consequences)
                  </span>
                </header>
                <ol type="a">
                  {g.consequences.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ol>
              </div>
            ))}
          </>
        )}
      </div>
    </Dialog>
  );
}

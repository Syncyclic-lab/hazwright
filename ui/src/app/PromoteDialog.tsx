// The one box that turns a checklist gap or a parked note into a recommendation.
import type { Action } from '../study/api';
import { causeText, scenariosOf, type Entries, type Index } from '../study/model';
import { canPromote, NEW_CAUSE, ON_STUDY, promotedNow, type PromoteChoice } from '../study/recommendations';
import { Dialog } from '../shared/ui';

export type PromoteTarget = {
  /** What is being promoted, shown above the wording: ['Checklist question', 'Are alarms ...?']. */
  about: [label: string, words: string];
  text: string;
  /** The recommendation made from it earlier. It is updated, and no second one is made. */
  itemId?: string;
  /** Null leaves an earlier one where it is. */
  where: PromoteChoice | null;
  /** Kept on a new recommendation, such as the checklist it came from. */
  values: Record<string, string>;
  /** Writes down on the checklist or the parked note which recommendation it became. */
  mark: (entries: Entries, itemId: string, text: string, where: PromoteChoice | null) => Action | null;
};

const KEEP = '__keep__';

export function PromoteDialog({ promote, entries, index, onChange, onConfirm, onCancel }: {
  promote: PromoteTarget;
  entries: Entries;
  index: Index;
  onChange: (next: PromoteTarget) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const now = promotedNow(entries, promote.itemId), where = promote.where;
  const put = (patch: Partial<PromoteChoice>) => onChange({ ...promote, where: { ...(where ?? ON_STUDY), ...patch } });
  const placeIn = (value: string) =>
    onChange({ ...promote, where: value === KEEP ? null : { ...ON_STUDY, nodeId: value } });
  const causes = where?.deviationId ? scenariosOf(index, where.deviationId) : [];
  return (
    <Dialog
      title={now ? 'Update recommendation' : 'Make a recommendation'} primaryText={now ? 'Update' : 'Make recommendation'} secondaryText="Cancel"
      primaryDisabled={!canPromote(promote.text, where)}
      onPrimary={onConfirm} onSecondary={onCancel} onClose={onCancel}
    >
      <div className="passphrase-dialog promote-dialog">
        <p><strong>{promote.about[0]}:</strong> {promote.about[1]}</p>
        <label>
          <span>Recommendation</span>
          <textarea
            className="field" rows={3} data-autofocus placeholder="Write what should be done" value={promote.text}
            onChange={(e) => onChange({ ...promote, text: e.target.value })}
          />
        </label>
        <label>
          <span>Where does it belong?</span>
          <select className="field" value={where ? where.nodeId : KEEP} disabled={Boolean(now && !now.canMove)} onChange={(e) => placeIn(e.target.value)}>
            {now && <option value={KEEP}>Where it is now ({now.label})</option>}
            <option value="">Study-level (the whole facility)</option>
            {index.nodes.map((n, i) => <option key={n.id} value={n.id}>{`Node ${i + 1}: ${n.text || 'Unnamed node'}`}</option>)}
          </select>
        </label>
        {where?.nodeId && (
          <label>
            <span>Deviation (optional)</span>
            <select className="field" value={where.deviationId} onChange={(e) => put({ deviationId: e.target.value, causeId: '', newCause: '' })}>
              <option value="">The whole node</option>
              {index.childrenOf(where.nodeId).map((d) => <option key={d.id} value={d.id}>{d.text || 'Unnamed deviation'}</option>)}
            </select>
          </label>
        )}
        {where?.deviationId && (
          <label>
            <span>Cause (optional)</span>
            <select className="field" value={where.causeId} onChange={(e) => put({ causeId: e.target.value })}>
              <option value="">Choose a cause</option>
              {causes.map((s, i) => {
                const cause = causeText(entries, s) || '(Blank cause)', consequence = s.detail.trim();
                return <option key={s.id} value={s.id}>{`${i + 1}. ${cause}${consequence ? `: ${consequence}` : ''}`}</option>;
              })}
              <option value={NEW_CAUSE}>+ New cause</option>
            </select>
          </label>
        )}
        {where?.causeId === NEW_CAUSE && (
          <label>
            <span>New cause</span>
            <input type="text" className="field" placeholder="Write the cause" value={where.newCause} onChange={(e) => put({ newCause: e.target.value })} />
          </label>
        )}
        {where && !where.causeId && <p>With no cause, it has no risk rating. Set its owner and due date in Recommendations.</p>}
        {now && !now.canMove && <p>It is used in {now.label}. To move it, change it on the worksheet.</p>}
      </div>
    </Dialog>
  );
}

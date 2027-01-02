// The type of a node, in the sheet's header. Another type may bring deviations the node
// does not have yet, so it asks whether to add them. It never takes any away.
import { useState } from 'react';
import type { Action } from '../study/api';
import { missingDeviations, nodeTypeActions, nodeTypeOf, type HazopSetup, type NodeType } from '../study/hazop';
import type { Entry } from '../study/model';
import { Dialog } from '../shared/ui';
import { plural } from './sheet/types';

type Props = {
  setup: HazopSetup;
  node: Entry;
  /** The names of the deviations the node has. */
  deviations: string[];
  onChange: (actions: Action[]) => void;
};

export function NodeTypePicker({ setup, node, deviations, onChange }: Props) {
  const [asking, setAsking] = useState<{ type: NodeType; missing: string[] } | null>(null);
  const now = nodeTypeOf(setup, node);

  const choose = (type: NodeType | undefined) => {
    if (!type) return;
    const missing = missingDeviations(type, deviations);
    if (missing.length) setAsking({ type, missing });
    else onChange(nodeTypeActions(node.id, type, []));
  };
  const answer = (type: NodeType, add: string[]) => {
    setAsking(null);
    onChange(nodeTypeActions(node.id, type, add));
  };

  return (
    <>
      <label className="banner-type" title={now ? `Type: ${now.name}` : 'Type: not set'}>
        <span>Type</span>
        <select
          aria-label="Node type"
          value={now?.id ?? ''}
          onChange={(e) => choose(setup.nodeTypes.find((t) => t.id === e.target.value))}
        >
          {!now && <option value="">not set</option>}
          {setup.nodeTypes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      {asking && (
        <Dialog
          title={`Change the type to ${asking.type.name}`}
          primaryText={`Change and add ${asking.missing.length}`}
          secondaryText="Change type only"
          onPrimary={() => answer(asking.type, asking.missing)}
          onSecondary={() => answer(asking.type, [])}
          onClose={() => setAsking(null)}
        >
          <p>
            {asking.type.name} has {plural(asking.missing.length, 'deviation')} that this node does not have:
          </p>
          <ul className="type-missing">
            {asking.missing.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
          <p>Add them to the node? The deviations it has now all stay.</p>
        </Dialog>
      )}
    </>
  );
}

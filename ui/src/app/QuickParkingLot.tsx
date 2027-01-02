// The small box that parks a question, a missing document or an action, from anywhere (Ctrl+Shift+N).
import { useId, useMemo, useState, type ReactNode } from 'react';
import { Dialog } from '../shared/ui';
import { newParkingItem, PARKING_CATEGORIES, PARKING_CATEGORY_LABELS, type ParkingCategory, type ParkingItem } from '../study/governance';
import { buildIndex, type Entries } from '../study/model';
import { teamOf } from '../study/study-details';
import './quick-parking-lot.scss';

type Props = {
  entries: Entries;
  defaultNodeId?: string;
  defaultDeviationId?: string;
  linkedCellLabel?: string;
  onAdd: (item: ParkingItem) => void;
  onClose: () => void;
};

const Labelled = ({ id, label, children }: { id: string; label: string; children: ReactNode }) => (
  <div className="park-field"><label htmlFor={id}>{label}</label>{children}</div>
);

export function QuickParkingLot({ entries, defaultNodeId = '', defaultDeviationId = '', linkedCellLabel, onAdd, onClose }: Props) {
  const index = useMemo(() => buildIndex(entries), [entries]), owners = useId();
  const [text, setText] = useState(''), [category, setCategory] = useState<ParkingCategory>('question'), [owner, setOwner] = useState('');
  const [nodeId, setNodeId] = useState(defaultNodeId), [deviationId, setDeviationId] = useState(defaultDeviationId);
  const deviations = nodeId ? index.childrenOf(nodeId).filter((e) => e.kind === 'deviation') : [];
  const submit = () => {
    if (!text.trim()) return;
    onAdd(newParkingItem({ text, category, nodeId: nodeId || undefined, deviationId: deviationId || undefined, owner }));
    onClose();
  };
  return (
    <Dialog title="Quick parking lot" primaryText="Add item" secondaryText="Cancel" primaryDisabled={!text.trim()} onPrimary={submit} onSecondary={onClose} onClose={onClose}>
      <div className="park-form" onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }}>
        <datalist id={owners}>{[...new Set(teamOf(entries).map((m) => m.name))].map((name) => <option key={name} value={name} />)}</datalist>
        {linkedCellLabel && <p className="psi-linked-banner">📌 Linked to cell: <strong>{linkedCellLabel}</strong></p>}
        <Labelled id="quick-pl-text" label="Question, missing data, or action">
          <textarea id="quick-pl-text" rows={3} data-autofocus placeholder="Capture now and return later..." value={text} onChange={(e) => setText(e.target.value)} />
        </Labelled>
        <div className="park-row">
          <Labelled id="quick-pl-cat" label="Category">
            <select id="quick-pl-cat" value={category} onChange={(e) => setCategory(e.target.value as ParkingCategory)}>
              {PARKING_CATEGORIES.map((c) => <option key={c} value={c}>{PARKING_CATEGORY_LABELS[c]}</option>)}
            </select>
          </Labelled>
          <Labelled id="quick-pl-owner" label="Owner">
            <input id="quick-pl-owner" list={owners} placeholder="Optional" value={owner} onChange={(e) => setOwner(e.target.value)} />
          </Labelled>
        </div>
        {index.nodes.length > 0 && (
          <div className="park-row">
            <Labelled id="quick-pl-node" label="Node">
              <select id="quick-pl-node" value={nodeId} onChange={(e) => { setNodeId(e.target.value); setDeviationId(''); }}>
                <option value="">General (no node)</option>
                {index.nodes.map((n) => <option key={n.id} value={n.id}>{n.text.trim() || '(unnamed node)'}</option>)}
              </select>
            </Labelled>
            {deviations.length > 0 && (
              <Labelled id="quick-pl-dev" label="Deviation">
                <select id="quick-pl-dev" value={deviationId} onChange={(e) => setDeviationId(e.target.value)}>
                  <option value="">Any deviation</option>
                  {deviations.map((d) => <option key={d.id} value={d.id}>{d.text.trim() || '(unnamed deviation)'}</option>)}
                </select>
              </Labelled>
            )}
          </div>
        )}
        <p className="park-hint">Ctrl+Enter to save · Esc to cancel</p>
      </div>
    </Dialog>
  );
}

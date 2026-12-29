// Non-blocking slide-over Global Parking Lot & PSI Gap Drawer (Ctrl+Shift+Q).
// Lets the scribe capture PSI gaps, off-topic items, assumptions, and P&ID redlines
// without blocking the active HAZOP worksheet.
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildIndex, type Entries } from './model';
import {
  PARKING_LOT_CATEGORIES,
  PARKING_LOT_CATEGORY_LABELS,
  addParkingLotItem,
  deleteParkingLotItem,
  toggleParkingLotResolved,
  type ParkingLotCategory,
  type SessionLogData,
} from './session-log';
import { Button } from './ui';

export type PsiDrawerProps = {
  open: boolean;
  data: SessionLogData;
  entries: Entries;
  activeNodeId?: string | null;
  onChange: (next: SessionLogData) => void;
  onClose: () => void;
  onSelectNode?: (nodeId: string) => void;
};

type CategoryFilter = 'all' | ParkingLotCategory;
type StatusFilter = 'open' | 'resolved' | 'all';

export function PsiDrawer({
  open,
  data,
  entries,
  activeNodeId,
  onChange,
  onClose,
  onSelectNode,
}: PsiDrawerProps) {
  const [category, setCategory] = useState<ParkingLotCategory>('psi-gap');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [nodeId, setNodeId] = useState<string>(activeNodeId ?? '');
  const [owner, setOwner] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');

  const titleInputRef = useRef<HTMLInputElement>(null);

  const index = useMemo(() => buildIndex(entries), [entries]);
  const nodeLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    index.nodes.forEach((n, i) => map.set(n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`));
    return map;
  }, [index.nodes]);

  useEffect(() => {
    if (open) {
      setNodeId(activeNodeId ?? '');
      window.setTimeout(() => titleInputRef.current?.focus(), 0);
    }
  }, [open, activeNodeId]);

  const counts = useMemo(() => {
    const byCat: Record<CategoryFilter, number> = {
      all: 0,
      'psi-gap': 0,
      'off-topic': 0,
      assumption: 0,
      redline: 0,
    };
    for (const item of data.parkingLot) {
      if (statusFilter === 'open' && item.resolved) continue;
      if (statusFilter === 'resolved' && !item.resolved) continue;
      byCat.all++;
      byCat[item.category]++;
    }
    return byCat;
  }, [data.parkingLot, statusFilter]);

  const filteredItems = useMemo(() => {
    return data.parkingLot.filter((item) => {
      if (statusFilter === 'open' && item.resolved) return false;
      if (statusFilter === 'resolved' && !item.resolved) return false;
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      return true;
    });
  }, [data.parkingLot, categoryFilter, statusFilter]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    onChange(
      addParkingLotItem(data, {
        category,
        title: title.trim(),
        detail: detail.trim(),
        ...(nodeId ? { nodeId } : {}),
        owner: owner.trim(),
      }),
    );
    setTitle('');
    setDetail('');
    titleInputRef.current?.focus();
  };

  return (
    <aside
      className="psi-drawer"
      role="complementary"
      aria-label="Global Parking Lot and PSI Gaps"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="psi-drawer-head">
        <div>
          <h2>Parking Lot &amp; PSI Gaps</h2>
          <span className="psi-drawer-shortcut">Ctrl+Shift+Q · Non-blocking quick capture</span>
        </div>
        <Button kind="subtle" aria-label="Close Parking Lot Drawer" onClick={onClose}>
          ✕
        </Button>
      </header>

      <form className="psi-quick-add" onSubmit={handleSubmit}>
        <div className="psi-cat-pills" role="radiogroup" aria-label="Item category">
          {PARKING_LOT_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              role="radio"
              aria-checked={category === cat}
              className={`psi-cat-pill cat-${cat}${category === cat ? ' selected' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {PARKING_LOT_CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>

        <input
          ref={titleInputRef}
          type="text"
          placeholder="Quick capture title (e.g. Missing PSV-401 relief calc)..."
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />

        <textarea
          rows={2}
          placeholder="Details, drawing ref, or action needed (optional)"
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
        />

        <div className="psi-add-row">
          <select aria-label="Linked node" value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
            <option value="">Study-wide</option>
            {index.nodes.map((n, i) => (
              <option key={n.id} value={n.id}>
                Node {i + 1}: {n.text || `Node ${i + 1}`}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Owner"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          />
          <Button kind="primary" type="submit" disabled={!title.trim()}>
            Add
          </Button>
        </div>
      </form>

      <div className="psi-filters">
        <div className="psi-filter-tabs" role="tablist" aria-label="Filter by category">
          <button
            type="button"
            role="tab"
            aria-selected={categoryFilter === 'all'}
            className={categoryFilter === 'all' ? 'active' : ''}
            onClick={() => setCategoryFilter('all')}
          >
            All ({counts.all})
          </button>
          {PARKING_LOT_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={categoryFilter === cat}
              className={categoryFilter === cat ? 'active' : ''}
              onClick={() => setCategoryFilter(cat)}
            >
              {PARKING_LOT_CATEGORY_LABELS[cat]} ({counts[cat]})
            </button>
          ))}
        </div>

        <div className="psi-status-toggle" role="group" aria-label="Filter by status">
          {(['open', 'resolved', 'all'] as const).map((st) => (
            <button
              key={st}
              type="button"
              className={statusFilter === st ? 'active' : ''}
              onClick={() => setStatusFilter(st)}
            >
              {st === 'open' ? 'Open' : st === 'resolved' ? 'Resolved' : 'All'}
            </button>
          ))}
        </div>
      </div>

      <div className="psi-list">
        {filteredItems.length === 0 ? (
          <p className="psi-empty">No matching items.</p>
        ) : (
          filteredItems.map((item) => {
            const linkedLabel = item.nodeId ? nodeLabelMap.get(item.nodeId) : undefined;
            return (
              <article key={item.id} className={`psi-item${item.resolved ? ' resolved' : ''}`}>
                <div className="psi-item-top">
                  <span className={`psi-badge cat-${item.category}`}>
                    {PARKING_LOT_CATEGORY_LABELS[item.category]}
                  </span>
                  {item.owner && <span className="psi-owner">Owner: {item.owner}</span>}
                  {linkedLabel &&
                    (onSelectNode && item.nodeId ? (
                      <button
                        type="button"
                        className="psi-node-chip"
                        onClick={() => onSelectNode(item.nodeId!)}
                        title={`Jump to ${linkedLabel}`}
                      >
                        {linkedLabel}
                      </button>
                    ) : (
                      <span className="psi-node-chip">{linkedLabel}</span>
                    ))}
                </div>
                <h3 className="psi-item-title">{item.title}</h3>
                {item.detail && <p className="psi-item-detail">{item.detail}</p>}
                <div className="psi-item-actions">
                  <Button
                    kind="subtle"
                    onClick={() => onChange(toggleParkingLotResolved(data, item.id))}
                  >
                    {item.resolved ? 'Reopen' : 'Resolve'}
                  </Button>
                  <Button
                    kind="danger"
                    onClick={() => onChange(deleteParkingLotItem(data, item.id))}
                  >
                    Delete
                  </Button>
                </div>
              </article>
            );
          })
        )}
      </div>
    </aside>
  );
}

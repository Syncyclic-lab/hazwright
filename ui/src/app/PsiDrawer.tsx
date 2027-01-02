import { useEffect, useMemo, useRef, useState } from 'react';
import type { Entries, Entry } from '../study/model';
import {
  PARKING_LOT_CATEGORIES, PARKING_LOT_CATEGORY_LABELS, addParkingLotItem,
  deleteParkingLotItem, disconnectParkingLotItem, toggleParkingLotResolved,
  type ParkingLotCategory, type ParkingLotItem, type SessionLogData,
} from '../study/session-log';
import { Button } from '../shared/ui';
import './session-log.scss';

export type PsiDrawerProps = {
  open: boolean;
  data: SessionLogData;
  entries: Entries;
  activeNodeId?: string | null;
  activeDeviationId?: string | null;
  onChange: (next: SessionLogData) => void;
  onClose: () => void;
  onSelectNode?: (nodeId: string, deviationId?: string) => void;
  onJumpToCell?: (target: { nodeId: string; deviationId?: string; scenarioId?: string; cellKey?: string }) => void;
  onConvertToRecommendation?: (item: ParkingLotItem) => void;
};

type CatFilter = 'all' | ParkingLotCategory;

export function PsiDrawer({
  open, data, entries, activeNodeId, activeDeviationId, onChange, onClose, onSelectNode, onJumpToCell, onConvertToRecommendation,
}: PsiDrawerProps) {
  const [cat, setCat] = useState<ParkingLotCategory>('question');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [nodeId, setNodeId] = useState(activeNodeId ?? '');
  const [deviationId, setDeviationId] = useState(activeDeviationId ?? '');
  const [owner, setOwner] = useState('');
  const [catFilter, setCatFilter] = useState<CatFilter>('all');
  const [stFilter, setStFilter] = useState<'open' | 'resolved' | 'all'>('open');
  const titleRef = useRef<HTMLInputElement>(null);

  /** Not when its recommendation has been deleted since. */
  const promoted = (it: ParkingLotItem) => entries.get(it.promotedItemId ?? '')?.kind === 'recommendation';
  const { nodes, labels, devsByNode, devLabels } = useMemo(() => {
    const list: Entry[] = [];
    const dMap = new Map<string, Entry[]>();
    const dLabels = new Map<string, string>();
    for (const e of entries.values()) {
      if (e.kind === 'node') list.push(e);
      else if (e.kind === 'deviation' && e.parent) {
        const arr = dMap.get(e.parent);
        if (arr) arr.push(e);
        else dMap.set(e.parent, [e]);
        dLabels.set(e.id, e.text.trim() || '(unnamed deviation)');
      }
    }
    list.sort((a, b) => a.position - b.position);
    for (const arr of dMap.values()) arr.sort((a, b) => a.position - b.position);
    const map = new Map<string, string>();
    list.forEach((n, i) => map.set(n.id, `Node ${i + 1}: ${n.text || `Node ${i + 1}`}`));
    return { nodes: list, labels: map, devsByNode: dMap, devLabels: dLabels };
  }, [entries]);

  useEffect(() => {
    if (open) {
      setNodeId(activeNodeId ?? '');
      setDeviationId(activeDeviationId ?? '');
      window.setTimeout(() => titleRef.current?.focus(), 0);
    }
  }, [open, activeNodeId, activeDeviationId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('dialog[open], [role="dialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const { counts, items } = useMemo(() => {
    const c: Record<CatFilter, number> = {
      all: 0, question: 0, 'psi-gap': 0, action: 0, 'follow-up': 0, assumption: 0, redline: 0, 'off-topic': 0,
    };
    const out = data.parkingLot.filter((i) => {
      if ((stFilter === 'open' && i.resolved) || (stFilter === 'resolved' && !i.resolved)) return false;
      c.all++; c[i.category]++;
      return catFilter === 'all' || i.category === catFilter;
    });
    return { counts: c, items: out };
  }, [data.parkingLot, catFilter, stFilter]);

  if (!open) return null;

  const nodeDevs = nodeId ? (devsByNode.get(nodeId) ?? []) : [];

  return (
    <aside className="psi-drawer" role="complementary" aria-label="Global Parking Lot and PSI Gaps" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <header className="psi-drawer-head">
        <div><h2>Parking Lot &amp; PSI Gaps</h2><span className="psi-drawer-shortcut">Ctrl+Shift+Q · Non-blocking quick capture</span></div>
        <Button kind="subtle" aria-label="Close Parking Lot Drawer" onClick={onClose}>✕</Button>
      </header>

      <form className="psi-quick-add" onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        onChange(addParkingLotItem(data, {
          category: cat,
          title: title.trim(),
          detail: detail.trim(),
          ...(nodeId ? { nodeId } : {}),
          ...(nodeId && deviationId ? { deviationId } : {}),
          owner: owner.trim(),
        }));
        setTitle(''); setDetail(''); titleRef.current?.focus();
      }}>
        <div className="psi-cat-pills" role="radiogroup" aria-label="Item category">
          {PARKING_LOT_CATEGORIES.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={cat === k} className={`psi-cat-pill cat-${k}${cat === k ? ' selected' : ''}`} onClick={() => setCat(k)}>
              {PARKING_LOT_CATEGORY_LABELS[k]}
            </button>
          ))}
        </div>
        <input ref={titleRef} type="text" placeholder="Quick capture title (e.g. Missing PSV-401 relief calc)..." value={title} onChange={(e) => setTitle(e.target.value)} required />
        <textarea rows={2} placeholder="Details, drawing ref, or action needed (optional)" value={detail} onChange={(e) => setDetail(e.target.value)} />
        <div className="psi-add-row">
          <select aria-label="Linked node" value={nodeId} onChange={(e) => { setNodeId(e.target.value); setDeviationId(''); }}>
            <option value="">Study-wide</option>
            {nodes.map((n, i) => <option key={n.id} value={n.id}>Node {i + 1}: {n.text || `Node ${i + 1}`}</option>)}
          </select>
          <input type="text" placeholder="Owner" value={owner} onChange={(e) => setOwner(e.target.value)} />
          <Button kind="primary" type="submit" disabled={!title.trim()}>Add</Button>
        </div>
        {nodeDevs.length > 0 && (
          <select aria-label="Linked deviation" value={deviationId} onChange={(e) => setDeviationId(e.target.value)}>
            <option value="">Any deviation</option>
            {nodeDevs.map((d) => <option key={d.id} value={d.id}>{d.text || '(unnamed deviation)'}</option>)}
          </select>
        )}
      </form>

      <div className="psi-filters">
        <div className="psi-filter-row">
          <span className="psi-filter-label">Category:</span>
          <div className="psi-filter-tabs" role="tablist" aria-label="Filter by category">
            {(['all', ...PARKING_LOT_CATEGORIES] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={catFilter === k} className={catFilter === k ? 'active' : ''} onClick={() => setCatFilter(k)}>
                {k === 'all' ? 'All' : PARKING_LOT_CATEGORY_LABELS[k]} ({counts[k]})
              </button>
            ))}
          </div>
        </div>
        <div className="psi-filter-row">
          <span className="psi-filter-label">Status:</span>
          <div className="psi-status-toggle" role="group" aria-label="Filter by status">
            {([['open', 'Open'], ['resolved', 'Resolved'], ['all', 'All']] as const).map(([st, l]) => (
              <button key={st} type="button" className={stFilter === st ? 'active' : ''} onClick={() => setStFilter(st)}>{l}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="psi-list">
        {!items.length ? <p className="psi-empty">No matching items.</p> : items.map((it) => {
          const lbl = it.nodeId ? labels.get(it.nodeId) : undefined;
          const devLbl = it.deviationId ? devLabels.get(it.deviationId) : undefined;
          const baseLoc = lbl && devLbl ? `${lbl} · ${devLbl}` : (lbl ?? devLbl);
          const loc = it.cellKey ? `${baseLoc ? `${baseLoc} · ` : ''}Linked cell` : it.scenarioId ? `${baseLoc ? `${baseLoc} · ` : ''}Scenario` : baseLoc;
          const isLinked = Boolean(it.nodeId || it.deviationId || it.scenarioId || it.cellKey);
          const canJump = Boolean(it.nodeId && (onJumpToCell || onSelectNode));
          return (
            <article key={it.id} className={`psi-item${it.resolved ? ' resolved' : ''}`} data-parking-id={it.id}>
              <div className="psi-item-top">
                <span className={`psi-badge cat-${it.category}`}>{PARKING_LOT_CATEGORY_LABELS[it.category]}</span>
                {promoted(it) && <span className="psi-promoted-badge">Converted to Rec</span>}
                {it.owner && <span className="psi-owner">Owner: {it.owner}</span>}
                {loc && (canJump ? (
                  <button
                    type="button"
                    className={`psi-node-chip${it.cellKey ? ' psi-cell-chip' : ''}`}
                    onClick={() => {
                      if (onJumpToCell && it.nodeId) {
                        onJumpToCell({ nodeId: it.nodeId, deviationId: it.deviationId, scenarioId: it.scenarioId, cellKey: it.cellKey });
                      } else if (onSelectNode && it.nodeId) {
                        onSelectNode(it.nodeId, it.deviationId);
                      }
                    }}
                    title={`Jump to ${loc}`}
                  >
                    {it.cellKey ? '📌 ' : ''}{loc}
                  </button>
                ) : <span className="psi-node-chip">{loc}</span>)}
              </div>
              <h3 className="psi-item-title">{it.title}</h3>
              {it.detail && <p className="psi-item-detail">{it.detail}</p>}
              <div className="psi-item-actions">
                {!promoted(it) && onConvertToRecommendation && (
                  <Button kind="primary" onClick={() => onConvertToRecommendation(it)}>Convert to Rec</Button>
                )}
                {isLinked && (
                  <Button kind="subtle" onClick={() => onChange(disconnectParkingLotItem(data, it.id))}>Disconnect</Button>
                )}
                <Button kind="subtle" onClick={() => onChange(toggleParkingLotResolved(data, it.id))}>{it.resolved ? 'Reopen' : 'Resolve'}</Button>
                <Button kind="danger" onClick={() => onChange(deleteParkingLotItem(data, it.id))}>Delete</Button>
              </div>
            </article>
          );
        })}
      </div>
    </aside>
  );
}

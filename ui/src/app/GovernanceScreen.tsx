import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { BufferedInput } from '../shared/BufferedInput';
import * as G from '../study/governance';
import { buildIndex, type Entries, type Entry } from '../study/model';
import { Button, Dialog } from '../shared/ui';
import './governance.scss';

export type GovernanceTab = 'drawings' | 'overview';
const TABS: readonly [GovernanceTab, string, string][] = [
  ['drawings', 'Drawings / P&IDs', 'Track controlled drawings, revisions, and study node coverage.'],
  ['overview', 'Governance Links', 'Jump to the unified Checklists, Sessions/Attendance, and Parking Lot tools.'],
];

export type GovernanceScreenProps = {
  entries: Entries;
  data?: G.GovernanceData;
  onEdit: (edit: G.GovernanceEdit) => void;
  /** Kept optional for backwards compatibility with callers. */
  onPromoteToRecommendation?: (item: G.ParkingItem, nodeId?: string) => void;
  onJumpToNode?: (nodeId: string, deviationId?: string) => void;
  /** Optional navigation callback to jump to unified Checklists, Sessions, or PSI Drawer. */
  onNavigate?: (view: string) => void;
  initialTab?: GovernanceTab | 'parking' | 'team' | 'checklists';
  undo?: string | null;
  onUndo?: () => void;
};

type Opt = readonly [string, string];
type Stat = readonly [ReactNode, ReactNode, string?];
type Col<K extends string> = readonly [K, string, string, string?, string?, string?];
type Ctx = {
  data: G.GovernanceData;
  nodes: Entry[];
  edit: (e: G.GovernanceEdit) => void;
  onJump?: (nid: string, did?: string) => void;
  onNavigate?: (view: string) => void;
};

const CAT_OPTS: Opt[] = G.PARKING_CATEGORIES.map((c) => [c, G.PARKING_CATEGORY_LABELS[c]]);
const lbl = (e: Entry | undefined, fb = '(unnamed node)') => e?.text.trim() || fb;
const Empty = ({ children }: { children: ReactNode }) => <div className="gov-empty">{children}</div>;
const Owners = ({ id, xs }: { id: string; xs: G.TeamMember[] }) => (
  <datalist id={id}>{xs.filter((m) => m.name.trim()).map((m) => <option key={m.id} value={m.name} />)}</datalist>
);

const Sel = ({ id, aria, v, opts, af, set }: { id?: string; aria?: string; v: string; opts: readonly Opt[]; af?: boolean; set: (v: string) => void }) => (
  <select id={id} aria-label={aria} data-autofocus={af || undefined} value={v} onChange={(e) => set(e.target.value)}>{opts.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
);

const F = ({ id, l, sz, ph, type = 'text', list, rows, af, opts, v, set }: { id: string; l: string; sz?: string; ph?: string; type?: string; list?: string; rows?: number; af?: boolean; opts?: readonly Opt[]; v: string; set: (v: string) => void }) => (
  <div className={`gov-field${sz ? ` ${sz}` : ''}`}>
    <label htmlFor={id}>{l}</label>
    {opts ? <Sel id={id} v={v} opts={opts} af={af} set={set} />
      : rows ? <textarea id={id} rows={rows} data-autofocus={af || undefined} placeholder={ph} value={v} onChange={(e) => set(e.target.value)} />
      : <input id={id} type={type} list={list} data-autofocus={af || undefined} placeholder={ph} value={v} onChange={(e) => set(e.target.value)} />}
  </div>
);

const Stats = ({ l, items }: { l: string; items: readonly Stat[] }) => (
  <div className="gov-stats" aria-label={l}>{items.map(([v, t, tone], i) => <div key={i} className={`gov-stat${tone ? ` is-${tone}` : ''}`}><strong>{v}</strong><span>{t}</span></div>)}</div>
);

const Card = ({ l, t, sub, act, children }: { l: string; t?: string; sub?: ReactNode; act?: ReactNode; children: ReactNode }) => (
  <section className="gov-card" aria-label={l}>
    <div className="gov-card-head">{act ? <><div><h2>{t ?? l}</h2>{sub && <small>{sub}</small>}</div>{act}</> : <><h2>{t ?? l}</h2>{sub && <small>{sub}</small>}</>}</div>
    {children}
  </section>
);

const Modal = ({ t, btn, dis, ok, close, onKey, children }: { t: string; btn: string; dis?: boolean; ok: () => void; close: () => void; onKey?: (e: KeyboardEvent) => void; children: ReactNode }) => (
  <Dialog title={t} primaryText={btn} secondaryText="Cancel" primaryDisabled={dis} onPrimary={ok} onSecondary={close} onClose={close}><div className="gov-quick-form" onKeyDown={onKey}>{children}</div></Dialog>
);

function NodeDev({ pfx, nodes, devs, nid, did, sz, setN, setD }: { pfx: string; nodes: Entry[]; devs: Entry[]; nid: string; did: string; sz?: string; setN: (v: string) => void; setD: (v: string) => void }) {
  if (!nodes.length) return null;
  return (
    <>
      <F id={`${pfx}-node`} l="Node" sz={sz} v={nid} opts={[['', 'General (no node)'], ...nodes.map((n): Opt => [n.id, lbl(n)])]} set={(v) => { setN(v); setD(''); }} />
      {devs.length > 0 && <F id={`${pfx}-dev`} l="Deviation" sz={sz} v={did} opts={[['', 'Any deviation'], ...devs.map((d): Opt => [d.id, lbl(d, '(unnamed deviation)')])]} set={setD} />}
    </>
  );
}

function CrudSection<R extends { id: string } & Record<K, string>, K extends string>({ l, t, sub, pfx, cols, init, phOf, btn, req, rows, regL, empty, exH, exC, add, patch, rm }: {
  l: string; t?: string; sub: string; pfx: string; cols: readonly Col<K>[]; init: () => Record<K, string>;
  phOf?: (k: K) => string | undefined; btn: string; req?: K; rows: R[]; regL?: string; empty?: string;
  exH?: ReactNode; exC?: (r: R) => ReactNode; add: (v: Record<K, string>, set: (v: Record<K, string>) => void) => void;
  patch: (id: string, k: K, s: string) => void; rm: (id: string) => void;
}) {
  const [v, setV] = useState(init), k0 = cols[0]![0];
  const tbl = (
    <div className="gov-table-scroll"><table className="gov-table">
      <thead><tr>{cols.map(([k, th]) => <th key={k} scope="col">{th}</th>)}{exH}<th scope="col" className="narrow">Actions</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.id}>
          {cols.map(([k, th, , , lb, tp = 'text']) => (
            <td key={k}>
              <BufferedInput type={tp} aria-label={`${lb ?? th} ${r[k0]}`} resetKey={`${r.id}-${k}`} value={r[k]} onCommit={(val) => patch(r.id, k, val)} />
            </td>
          ))}
          {exC?.(r)}
          <td className="narrow"><Button kind="danger" aria-label={`Remove ${r[k0] || 'item'}`} onClick={() => rm(r.id)}>Remove</Button></td>
        </tr>
      ))}</tbody>
    </table></div>
  );
  return (
    <>
      <Card l={l} t={t} sub={sub}>
        <form className="gov-form-grid" onSubmit={(e) => { e.preventDefault(); if (!req || v[req].trim()) add(v, setV); }}>
          {cols.map(([k, th, sz, ph, lb, tp]) => <F key={k} id={`${pfx}-${k}`} l={lb ?? th} sz={sz} type={tp} ph={phOf?.(k) || ph || undefined} v={v[k]} set={(s) => setV((d) => ({ ...d, [k]: s }))} />)}
          <Button type="submit" kind="primary" disabled={Boolean(req && !v[req].trim())}>{btn}</Button>
        </form>
        {!regL && rows.length > 0 && tbl}
      </Card>
      {regL && (!rows.length ? <Empty>{empty}</Empty> : <Card l={regL}>{tbl}</Card>)}
    </>
  );
}

function useDraft(n0 = '', d0 = '', o0 = '') {
  const [text, setText] = useState(''), [cat, setCat] = useState<G.ParkingCategory>('question');
  const [nid, setN] = useState(n0), [did, setD] = useState(d0), [owner, setOwner] = useState(o0);
  const build = () => (text.trim() ? G.newParkingItem({ text: text.trim(), category: cat, nodeId: nid || undefined, deviationId: did || undefined, owner }) : null);
  return { text, setText, cat, setCat, nid, setN, did, setD, owner, setOwner, build };
}

const DRW_COLS: readonly Col<'number' | 'title' | 'revision' | 'date'>[] = [
  ['number', 'Number', 'md', 'e.g. PID-101', 'Drawing number'],
  ['title', 'Title', 'grow', 'e.g. Feed Surge Drum'],
  ['revision', 'Rev', 'sm', 'Rev C', 'Revision'],
  ['date', 'Date', 'sm', '', 'Date', 'date'],
];
const initDrw = () => ({ number: '', title: '', revision: '', date: '' });

export function GovernanceScreen({ entries, data: dp, onEdit, onJumpToNode, onNavigate, initialTab = 'drawings', undo, onUndo }: GovernanceScreenProps) {
  const [tab, setTab] = useState<GovernanceTab>(initialTab === 'overview' ? 'overview' : 'drawings');
  const data = dp ?? G.governanceOf(entries);
  const idx = useMemo(() => buildIndex(entries), [entries]);
  const bid = useId();
  const [, curLbl, curAbout] = TABS.find(([id]) => id === tab) ?? TABS[0]!;
  const ctx: Ctx = { data, nodes: idx.nodes, edit: onEdit, onJump: onJumpToNode, onNavigate };

  function onKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const n = TABS.length;
    const m: Record<string, number> = { ArrowRight: (i + 1) % n, ArrowDown: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 };
    const next = m[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const id = TABS[next]![0];
    setTab(id);
    document.getElementById(`${bid}-tab-${id}`)?.focus();
  }

  return (
    <div className="gov-screen">
      <div className="gov-nav" role="tablist" aria-label="Workshop governance">
        <h2>Governance</h2>
        {TABS.map(([id, label], i) => {
          const sel = id === tab;
          const b = id === 'drawings' ? data.drawings.length : 3;
          return (
            <button key={id} id={`${bid}-tab-${id}`} type="button" role="tab" className="gov-tab" aria-selected={sel} aria-controls={`${bid}-panel-${id}`} tabIndex={sel ? 0 : -1} onClick={() => setTab(id)} onKeyDown={(e) => onKey(e, i)}>
              <span>{label}</span><span className="gov-tab-badge">{b}</span>
            </button>
          );
        })}
      </div>
      <main className="gov-page" role="tabpanel" id={`${bid}-panel-${tab}`} aria-labelledby={`${bid}-tab-${tab}`}>
        <div className="gov-inner">
          <header className="gov-head">
            <div><h1>{curLbl}</h1><p>{curAbout}</p></div>
            {onUndo && <Button disabled={!undo} onClick={onUndo}>{undo ? `Undo: ${undo}` : 'Nothing to undo'}</Button>}
          </header>
          {tab === 'drawings' ? <DrawingsTab {...ctx} /> : <OverviewTab {...ctx} />}
        </div>
      </main>
    </div>
  );
}

function DrawingsTab({ data, nodes, edit, onJump }: Ctx) {
  const byN = useMemo(() => G.drawingByNode(data), [data]);
  const miss = useMemo(() => nodes.filter((n) => !byN.get(n.id)?.length).length, [nodes, byN]);
  return (
    <>
      <Stats l="Drawing register summary" items={[[data.drawings.length, 'Drawings'], [nodes.length - miss, 'Nodes covered', 'success'], [miss, 'Nodes without P&ID', miss > 0 && nodes.length > 0 ? 'warn' : undefined]]} />
      <CrudSection l="Add drawing" t="Add drawing or document" sub="Link P&IDs or documents to study nodes." pfx="gov-drw" cols={DRW_COLS} init={initDrw} btn="Add drawing" req="number" rows={data.drawings} regL="Drawing register" empty="No drawings registered yet." exH={<th scope="col">Assigned nodes</th>} exC={(d) => (
        <td>{!nodes.length ? <span className="gov-muted">No study nodes yet</span> : (
          <div className="gov-node-checks">{nodes.map((n) => {
            const on = d.nodeIds.includes(n.id);
            return <label key={n.id} className={`gov-node-check${on ? ' is-linked' : ''}`}><input type="checkbox" checked={on} onChange={(e) => edit({ change: 'setDrawingNode', drawingId: d.id, nodeId: n.id, linked: e.target.checked })} /><span>{lbl(n, '(unnamed)')}</span></label>;
          })}</div>
        )}</td>
      )} add={(v, set) => { edit({ change: 'addDrawing', drawing: G.newDrawing(v) }); set(initDrw()); }} patch={(id, k, s) => edit({ change: 'updateDrawing', id, patch: { [k]: s } })} rm={(id) => edit({ change: 'removeDrawing', id })} />
      {nodes.length > 0 && (
        <Card l="Coverage by node" sub="Amber nodes have no assigned drawings.">
          <div className="gov-coverage-grid">{nodes.map((n) => {
            const xs = byN.get(n.id) ?? [], nm = lbl(n);
            return <div key={n.id} className={`gov-coverage-item${!xs.length ? ' is-missing' : ''}`}>{onJump ? <button type="button" className="gov-node-link" onClick={() => onJump(n.id)}>{nm}</button> : <strong>{nm}</strong>}<span>{!xs.length ? 'No drawings assigned' : xs.map((d) => (d.revision ? `${d.number} (${d.revision})` : d.number)).join(', ')}</span></div>;
          })}</div>
        </Card>
      )}
    </>
  );
}

function OverviewTab({ onNavigate }: Ctx) {
  return (
    <Card l="Unified governance tools" t="Single source of truth" sub="Parking Lot, Attendance, and Checklists live in their dedicated workspace modules so every entry appears consistently in session wrap-ups and exported reports.">
      <div className="gov-coverage-grid">
        <div className="gov-coverage-item">
          <strong>Checklists</strong>
          <span>OSHA 1910.119(e) human factors, facility siting, prior incidents, and custom compliance checklists.</span>
          {onNavigate && <Button kind="secondary" onClick={() => onNavigate('checklists')}>Open Checklists →</Button>}
        </div>
        <div className="gov-coverage-item">
          <strong>Parking Lot &amp; PSI Drawer</strong>
          <span>Capture open questions, missing PSI data, and workshop follow-ups (Ctrl+Shift+N from anywhere).</span>
          {onNavigate && <Button kind="secondary" onClick={() => onNavigate('psi')}>Open PSI Drawer →</Button>}
        </div>
        <div className="gov-coverage-item">
          <strong>Sessions &amp; Attendance</strong>
          <span>Track PHA team roster, session dates, node coverage, and daily wrap-up logs from the session bar.</span>
          {onNavigate && <Button kind="secondary" onClick={() => onNavigate('sessions')}>Open Sessions →</Button>}
        </div>
      </div>
    </Card>
  );
}

export type QuickParkingLotProps = { entries: Entries; defaultNodeId?: string; defaultDeviationId?: string; defaultOwner?: string; linkedCellLabel?: string; onAdd: (item: G.ParkingItem) => void; onClose: () => void };

export function QuickParkingLot({ entries, defaultNodeId = '', defaultDeviationId = '', defaultOwner = '', linkedCellLabel, onAdd, onClose }: QuickParkingLotProps) {
  const idx = useMemo(() => buildIndex(entries), [entries]), oid = useId(), d = useDraft(defaultNodeId, defaultDeviationId, defaultOwner);
  const submit = () => { const item = d.build(); if (item) { onAdd(item); onClose(); } };
  return (
    <Modal t="Quick parking lot" btn="Add item" dis={!d.text.trim()} ok={submit} close={onClose} onKey={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }}>
      <Owners id={oid} xs={G.governanceOf(entries).members} />
      {linkedCellLabel && <p className="psi-linked-banner">📌 Linked to cell: <strong>{linkedCellLabel}</strong></p>}
      <F id="quick-pl-text" l="Question, missing data, or action" rows={3} af ph="Capture now and return later..." v={d.text} set={d.setText} />
      <div className="gov-quick-row">
        <F id="quick-pl-cat" l="Category" v={d.cat} opts={CAT_OPTS} set={(v) => d.setCat(v as G.ParkingCategory)} />
        <F id="quick-pl-owner" l="Owner" list={oid} ph="Optional" v={d.owner} set={d.setOwner} />
      </div>
      {idx.nodes.length > 0 && <div className="gov-quick-row"><NodeDev pfx="quick-pl" nodes={idx.nodes} devs={d.nid ? idx.childrenOf(d.nid).filter((e) => e.kind === 'deviation') : []} nid={d.nid} did={d.did} setN={d.setN} setD={d.setD} /></div>}
      <p className="gov-muted">Ctrl+Enter to save · Esc to cancel</p>
    </Modal>
  );
}

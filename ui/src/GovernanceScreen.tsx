import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import * as G from './governance';
import { buildIndex, type Entries, type Entry } from './model';
import { Button, Dialog } from './ui';
import './governance.scss';

export type GovernanceTab = 'parking' | 'team' | 'drawings' | 'checklists';
const TABS: readonly [GovernanceTab, string, string][] = [
  ['parking', 'Parking Lot', 'Capture open questions, missing data, and workshop follow-ups.'],
  ['team', 'Team & Attendance', 'Maintain the PHA team roster, session log, and attendance matrix.'],
  ['drawings', 'Drawings / P&IDs', 'Track controlled drawings, revisions, and study node coverage.'],
  ['checklists', 'Checklists', 'Document OSHA 1910.119(e) human factors, siting, and prior incidents.'],
];
export type GovernanceScreenProps = {
  entries: Entries; data?: G.GovernanceData; onEdit: (edit: G.GovernanceEdit) => void;
  onPromoteToRecommendation?: (item: G.ParkingItem, nodeId?: string) => void;
  onJumpToNode?: (nodeId: string, deviationId?: string) => void;
  initialTab?: GovernanceTab; undo?: string | null; onUndo?: () => void;
};
type Opt = readonly [string, string];
type Stat = readonly [ReactNode, ReactNode, string?];
type Col<K extends string> = readonly [K, string, string, string?, string?, string?];
type Ctx = { data: G.GovernanceData; entries: Entries; nodes: Entry[]; devsOf: (id: string) => Entry[]; oid: string; sum: G.ChecklistSummary; edit: (e: G.GovernanceEdit) => void; onPromote?: (i: G.ParkingItem, nid?: string) => void; onJump?: (nid: string, did?: string) => void };

const CAT_OPTS: Opt[] = G.PARKING_CATEGORIES.map((c) => [c, G.PARKING_CATEGORY_LABELS[c]]);
const ST_OPTS: Opt[] = G.PARKING_STATUSES.map((s) => [s, G.PARKING_STATUS_LABELS[s]]);
const CL_OPTS: Opt[] = G.CHECKLIST_STATUSES.map((s) => [s, G.CHECKLIST_STATUS_LABELS[s]]);
const lbl = (e: Entry | undefined, fb = '(unnamed node)') => e?.text.trim() || fb;
const Empty = ({ children }: { children: ReactNode }) => <div className="gov-empty">{children}</div>;
const Owners = ({ id, xs }: { id: string; xs: G.TeamMember[] }) => <datalist id={id}>{xs.filter((m) => m.name.trim()).map((m) => <option key={m.id} value={m.name} />)}</datalist>;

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
          {cols.map(([k, th, , , lb, tp = 'text']) => <td key={k}><input type={tp} aria-label={`${lb ?? th} ${r[k0]}`} value={r[k]} onChange={(e) => patch(r.id, k, e.target.value)} /></td>)}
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

export function GovernanceScreen({ entries, data: dp, onEdit, onPromoteToRecommendation, onJumpToNode, initialTab = 'parking', undo, onUndo }: GovernanceScreenProps) {
  const [tab, setTab] = useState<GovernanceTab>(initialTab);
  const data = dp ?? G.governanceOf(entries), idx = useMemo(() => buildIndex(entries), [entries]);
  const openN = useMemo(() => G.openParkingCount(data), [data]), sum = useMemo(() => G.checklistSummary(data), [data]);
  const oid = useId(), bid = useId(), [, curLbl, curAbout] = TABS.find(([id]) => id === tab) ?? TABS[0]!;
  const ctx: Ctx = { data, entries, nodes: idx.nodes, devsOf: (id) => idx.childrenOf(id).filter((e) => e.kind === 'deviation'), oid, sum, edit: onEdit, onPromote: onPromoteToRecommendation, onJump: onJumpToNode };

  function onKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const n = TABS.length, m: Record<string, number> = { ArrowRight: (i + 1) % n, ArrowDown: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 };
    const next = m[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const id = TABS[next]![0]; setTab(id); document.getElementById(`${bid}-tab-${id}`)?.focus();
  }

  return (
    <div className="gov-screen">
      <Owners id={oid} xs={data.members} />
      <div className="gov-nav" role="tablist" aria-label="Workshop governance">
        <h2>Governance</h2>
        {TABS.map(([id, label], i) => {
          const sel = id === tab, b = id === 'parking' ? openN : id === 'team' ? data.members.length : id === 'drawings' ? data.drawings.length : `${sum.answered}/${sum.total}`;
          return (
            <button key={id} id={`${bid}-tab-${id}`} type="button" role="tab" className="gov-tab" aria-selected={sel} aria-controls={`${bid}-panel-${id}`} tabIndex={sel ? 0 : -1} onClick={() => setTab(id)} onKeyDown={(e) => onKey(e, i)}>
              <span>{label}</span><span className={`gov-tab-badge${id === 'parking' && openN > 0 ? ' is-open' : ''}`}>{b}</span>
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
          {tab === 'parking' ? <ParkingTab {...ctx} /> : tab === 'team' ? <TeamTab {...ctx} /> : tab === 'drawings' ? <DrawingsTab {...ctx} /> : <ChecklistsTab {...ctx} />}
        </div>
      </main>
    </div>
  );
}

function ParkingTab({ data, entries, nodes, devsOf, oid, edit, onPromote, onJump }: Ctx) {
  const d = useDraft();
  const [stF, setStF] = useState<'all' | G.ParkingStatus>('all'), [catF, setCatF] = useState<'all' | G.ParkingCategory>('all');
  const [ndF, setNdF] = useState('all'), [q, setQ] = useState('');
  const [prom, setProm] = useState<G.ParkingItem | null>(null), [promNd, setPromNd] = useState('');

  const cnt = useMemo(() => {
    let open = 0, res = 0, prm = 0;
    for (const i of data.parkingLot) if (i.status === 'open') open++; else if (i.status === 'resolved') res++; else prm++;
    return { open, res, prm, total: data.parkingLot.length };
  }, [data.parkingLot]);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return data.parkingLot.filter((i) =>
      (stF === 'all' || i.status === stF) && (catF === 'all' || i.category === catF) &&
      (ndF === '__none__' ? !i.nodeId : ndF === 'all' || i.nodeId === ndF) &&
      (!s || `${i.text} ${i.owner} ${i.resolution}`.toLowerCase().includes(s)),
    );
  }, [data.parkingLot, stF, catF, ndF, q]);

  const nOpts = useMemo(() => nodes.map((n): Opt => [n.id, lbl(n)]), [nodes]);
  const flt: readonly [string, string, Opt[], (v: string) => void][] = [
    ['Filter by status', stF, [['all', 'All statuses'], ...ST_OPTS], (v) => setStF(v as 'all' | G.ParkingStatus)],
    ['Filter by category', catF, [['all', 'All categories'], ...CAT_OPTS], (v) => setCatF(v as 'all' | G.ParkingCategory)],
    ['Filter by node', ndF, [['all', 'All nodes'], ['__none__', 'General (no node)'], ...nOpts], setNdF],
  ];

  return (
    <>
      <Stats l="Parking lot summary" items={[[cnt.open, 'Open', cnt.open > 0 ? 'warn' : undefined], [cnt.res, 'Resolved', 'success'], [cnt.prm, 'Promoted', 'accent'], [cnt.total, 'Total items']]} />
      <Card l="Quick add parking lot item" t="Add parking lot item" sub="Ctrl+Shift+N captures from anywhere.">
        <form className="gov-form-grid" onSubmit={(e) => { e.preventDefault(); const item = d.build(); if (item) { edit({ change: 'addParkingItem', item }); d.setText(''); } }}>
          <F id="gov-pl-text" l="Item description" sz="grow" ph="e.g. Confirm PSV-104 set pressure" v={d.text} set={d.setText} />
          <F id="gov-pl-cat" l="Category" sz="sm" v={d.cat} opts={CAT_OPTS} set={(v) => d.setCat(v as G.ParkingCategory)} />
          <NodeDev pfx="gov-pl" nodes={nodes} devs={d.nid ? devsOf(d.nid) : []} nid={d.nid} did={d.did} sz="md" setN={d.setN} setD={d.setD} />
          <F id="gov-pl-owner" l="Owner" sz="md" list={oid} ph="Assignee" v={d.owner} set={d.setOwner} />
          <Button type="submit" kind="primary" disabled={!d.text.trim()}>Add item</Button>
        </form>
      </Card>
      <div className="gov-filters" role="search" aria-label="Filter parking lot items">
        <input type="search" aria-label="Search parking lot" placeholder="Search items, owners, or resolutions..." value={q} onChange={(e) => setQ(e.target.value)} />
        {flt.map(([a, v, opts, fn]) => <Sel key={a} aria={a} v={v} opts={opts} set={fn} />)}
      </div>
      {!list.length ? <Empty>{!data.parkingLot.length ? 'No parking lot items yet.' : 'No items match filters.'}</Empty> : <div className="gov-parking-list">{list.map((i) => {
        const ne = i.nodeId ? entries.get(i.nodeId) : undefined, de = i.deviationId ? entries.get(i.deviationId) : undefined;
        const nTxt = ne ? `${lbl(ne)}${de ? ` · ${lbl(de, '')}` : ''}` : '', patch = (p: Partial<G.ParkingItem>) => edit({ change: 'updateParkingItem', id: i.id, patch: p });
        return (
          <article key={i.id} className={`gov-parking-item is-${i.status}`}>
            <div className="gov-parking-top">
              <div className="gov-parking-text">
                <div className="gov-meta-row">
                  <span className={`gov-pill cat-${i.category}`}>{G.PARKING_CATEGORY_LABELS[i.category]}</span>
                  <span className={`gov-pill status-${i.status}`}>{G.PARKING_STATUS_LABELS[i.status]}</span>
                  {ne && (onJump ? <button type="button" className="gov-node-link" onClick={() => onJump(ne.id, de?.id)}>{nTxt}</button> : <span>{nTxt}</span>)}
                  <span>Created {i.createdAt || '—'}</span>
                </div>
                <p>{i.text}</p>
              </div>
              <div className="gov-parking-actions">
                {onPromote && i.status !== 'promoted' && <Button onClick={() => { setProm(i); setPromNd(i.nodeId && entries.has(i.nodeId) ? i.nodeId : (nodes[0]?.id ?? '')); }}>Promote to recommendation</Button>}
                <Button kind="danger" aria-label={`Remove parking lot item: ${i.text}`} onClick={() => edit({ change: 'removeParkingItem', id: i.id })}>Remove</Button>
              </div>
            </div>
            <div className="gov-parking-edit">
              <F id={`pl-status-${i.id}`} l="Status" sz="sm" v={i.status} opts={ST_OPTS} set={(v) => patch({ status: v as G.ParkingStatus })} />
              <F id={`pl-owner-${i.id}`} l="Owner" sz="md" list={oid} ph="Unassigned" v={i.owner} set={(owner) => patch({ owner })} />
              <F id={`pl-res-${i.id}`} l="Resolution / notes" sz="grow" ph="Decision, answer, or follow-up" v={i.resolution} set={(resolution) => patch({ resolution })} />
            </div>
          </article>
        );
      })}</div>}
      {prom && (
        <Modal t="Promote to recommendation" btn="Promote" close={() => setProm(null)} ok={() => {
          if (onPromote) onPromote(prom, promNd || undefined);
          else edit({ change: 'markPromoted', id: prom.id, resolution: prom.resolution || 'Promoted to recommendation' });
          setProm(null);
        }}>
          <p>{prom.text}</p>
          <F id="gov-promote-node" l="Target node" af v={promNd} opts={[['', 'No specific node'], ...nOpts]} set={setPromNd} />
          <p className="gov-muted">Passes item to recommendations and marks it Promoted.</p>
        </Modal>
      )}
    </>
  );
}

const MEM_COLS: readonly Col<'name' | 'role' | 'discipline' | 'company' | 'email'>[] = [
  ['name', 'Name', 'grow', 'Full name'], ['role', 'Role', 'md', 'Facilitator, Scribe, SME...'],
  ['discipline', 'Discipline', 'md', 'Process, Ops, I&E...'], ['company', 'Company', 'md', 'Organization'],
  ['email', 'Email', 'md', 'name@example.com', 'Email', 'email'],
];
const SESS_COLS: readonly Col<'label' | 'date' | 'notes'>[] = [
  ['label', 'Label', 'md', '', 'Session label'], ['date', 'Date', 'sm', '', 'Date', 'date'], ['notes', 'Notes', 'grow', 'Nodes covered or key decisions'],
];
const DRW_COLS: readonly Col<'number' | 'title' | 'revision' | 'date'>[] = [
  ['number', 'Number', 'md', 'e.g. PID-101', 'Drawing number'], ['title', 'Title', 'grow', 'e.g. Feed Surge Drum'],
  ['revision', 'Rev', 'sm', 'Rev C', 'Revision'], ['date', 'Date', 'sm', '', 'Date', 'date'],
];
const initMem = () => ({ name: '', role: '', discipline: '', company: '', email: '' });
const initDrw = () => ({ number: '', title: '', revision: '', date: '' });

function TeamTab({ data, edit }: Ctx) {
  const mat = useMemo(() => G.attendanceMatrix(data), [data]);
  return (
    <>
      <Card l="Attendance matrix" sub={`${data.members.length} member${data.members.length === 1 ? '' : 's'} × ${data.sessions.length} session${data.sessions.length === 1 ? '' : 's'}`}>
        {!data.members.length || !data.sessions.length ? <Empty>Add at least one member and one session below.</Empty> : (
          <div className="gov-table-scroll"><table className="gov-table gov-matrix">
            <thead><tr><th className="sticky-col" scope="col">Team member</th>{mat.sessions.map((s) => <th key={s.id} className="session-col" scope="col">{s.label || 'Untitled'}<small>{s.date || 'No date'}</small></th>)}<th className="total-col" scope="col">Total</th></tr></thead>
            <tbody>{mat.members.map((m) => (
              <tr key={m.id}>
                <th className="sticky-col" scope="row">{m.name || '(unnamed)'}{(m.role || m.discipline) && <span className="member-sub">{[m.role, m.discipline].filter(Boolean).join(' · ')}</span>}</th>
                {mat.sessions.map((s) => <td key={s.id} className="check-cell"><label><input type="checkbox" checked={mat.isPresent(m.id, s.id)} aria-label={`${m.name || 'Member'} attended ${s.label || s.date || 'session'}`} onChange={(e) => edit({ change: 'setAttendance', sessionId: s.id, memberId: m.id, present: e.target.checked })} /></label></td>)}
                <td className="total-col">{mat.memberTotals[m.id] ?? 0}/{mat.sessions.length}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr><th className="sticky-col" scope="row">Present per session</th>{mat.sessions.map((s) => <td key={s.id} className="total-col">{mat.sessionTotals[s.id] ?? 0}/{mat.members.length}</td>)}<td className="total-col">—</td></tr></tfoot>
          </table></div>
        )}
      </Card>
      <CrudSection l="Team roster" sub="Removing a member clears their session attendance." pfx="gov-mem" cols={MEM_COLS} init={initMem} btn="Add member" req="name" rows={data.members} add={(v, set) => { edit({ change: 'addMember', member: G.newTeamMember(v) }); set(initMem()); }} patch={(id, k, s) => edit({ change: 'updateMember', id, patch: { [k]: s } })} rm={(id) => edit({ change: 'removeMember', id })} />
      <CrudSection l="Workshop sessions" t="Sessions" sub="Record each workshop day or review meeting." pfx="gov-sess" cols={SESS_COLS} init={() => ({ label: '', date: G.todayIsoDate(), notes: '' })} phOf={(k) => (k === 'label' ? `Session ${data.sessions.length + 1}` : undefined)} btn="Add session" rows={data.sessions} exH={<th scope="col" className="narrow">Present</th>} exC={(s) => <td className="narrow">{mat.sessionTotals[s.id] ?? 0}</td>} add={(v, set) => { edit({ change: 'addSession', session: G.newSession({ label: v.label.trim() || `Session ${data.sessions.length + 1}`, date: v.date, notes: v.notes }) }); set({ ...v, label: '', notes: '' }); }} patch={(id, k, s) => edit({ change: 'updateSession', id, patch: { [k]: s } })} rm={(id) => edit({ change: 'removeSession', id })} />
    </>
  );
}

function DrawingsTab({ data, nodes, edit, onJump }: Ctx) {
  const byN = useMemo(() => G.drawingByNode(data), [data]), miss = useMemo(() => nodes.filter((n) => !byN.get(n.id)?.length).length, [nodes, byN]);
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

function ChecklistsTab({ data, sum, edit }: Ctx) {
  const [selId, setSelId] = useState(data.checklists[0]?.id ?? ''), [stF, setStF] = useState<'all' | G.ChecklistStatus>('all');
  const [qTxt, setQTxt] = useState(''), [open, setOpen] = useState(false), [title, setTitle] = useState(''), [desc, setDesc] = useState('');
  const cur = data.checklists.find((c) => c.id === selId) ?? data.checklists[0];
  const qs = useMemo(() => (!cur ? [] : stF === 'all' ? cur.questions : cur.questions.filter((q) => q.status === stF)), [cur, stF]);
  const done = sum.percentComplete === 100 && sum.total > 0;
  return (
    <>
      <Stats l="Checklist compliance summary" items={[[`${sum.percentComplete}%`, `Complete (${sum.answered}/${sum.total})`, done ? 'success' : 'accent'], [sum.yes, 'Yes', 'success'], [sum.no, 'No (findings)', sum.no > 0 ? 'danger' : undefined], [sum.na, 'N/A'], [sum.unanswered, 'Unanswered', sum.unanswered > 0 ? 'warn' : undefined]]} />
      <div className="gov-progress-track" aria-label={`Overall checklist completion ${sum.percentComplete}%`}><div className={`gov-progress-fill${done ? ' is-complete' : ''}`} style={{ width: `${sum.percentComplete}%` }} /></div>
      <div className="gov-checklist-tabs" role="group" aria-label="Select checklist">
        {data.checklists.map((cl) => {
          const c = sum.byChecklist[cl.id];
          return <button key={cl.id} type="button" className="gov-checklist-pill" aria-pressed={cl.id === cur?.id} onClick={() => setSelId(cl.id)}><strong>{cl.title}</strong><small>{c ? `${c.answered}/${c.total} answered` : '0/0 answered'}{c && c.no > 0 ? ` · ${c.no} No` : ''}</small></button>;
        })}
        <Button onClick={() => setOpen(true)}>+ New checklist</Button>
      </div>
      {!cur ? <Empty>No checklists yet.</Empty> : (
        <Card l={cur.title} sub={cur.description || undefined} act={
          <div className="gov-parking-actions">
            <Sel aria="Filter checklist questions" v={stF} opts={[['all', `All (${sum.byChecklist[cur.id]?.total ?? 0})`], ...CL_OPTS]} set={(v) => setStF(v as 'all' | G.ChecklistStatus)} />
            <Button kind="danger" onClick={() => { const fb = data.checklists.find((c) => c.id !== cur.id)?.id ?? ''; edit({ change: 'removeChecklist', id: cur.id }); setSelId(fb); }}>Remove checklist</Button>
          </div>
        }>
          {!qs.length ? <Empty>No questions match this filter.</Empty> : <div className="gov-question-list">{qs.map((q) => {
            const patch = (p: { status?: G.ChecklistStatus; notes?: string; recommendationText?: string | null }) => edit({ change: 'updateChecklistQuestion', checklistId: cur.id, questionId: q.id, patch: p });
            return (
              <article key={q.id} className={`gov-question status-${q.status}`}>
                <div className="gov-question-head">
                  <p>{q.prompt}</p>
                  <div className="gov-status-group" role="group" aria-label={`Status for: ${q.prompt}`}>
                    {G.CHECKLIST_STATUSES.map((s) => <button key={s} type="button" className={`val-${s}`} aria-pressed={q.status === s} onClick={() => patch({ status: s })}>{G.CHECKLIST_STATUS_LABELS[s]}</button>)}
                  </div>
                </div>
                <div className="gov-question-fields">
                  <F id={`cl-notes-${q.id}`} l="Notes" rows={2} v={q.notes} ph="Evidence, observations, or justification" set={(notes) => patch({ notes })} />
                  {(q.status === 'no' || Boolean(q.recommendationText)) && <F id={`cl-rec-${q.id}`} l="Recommendation text" rows={2} v={q.recommendationText ?? ''} ph="Recommended follow-up action" set={(v) => patch({ recommendationText: v || null })} />}
                </div>
                <div className="gov-parking-actions"><Button kind="subtle" aria-label={`Remove question: ${q.prompt}`} onClick={() => edit({ change: 'removeChecklistQuestion', checklistId: cur.id, questionId: q.id })}>Remove question</Button></div>
              </article>
            );
          })}</div>}
          <form className="gov-form-grid" onSubmit={(e) => { e.preventDefault(); if (qTxt.trim()) { edit({ change: 'addChecklistQuestion', checklistId: cur.id, question: G.newChecklistQuestion({ prompt: qTxt }) }); setQTxt(''); } }}>
            <F id="gov-cl-new-q" l={`Add question to ${cur.title}`} sz="grow" ph="Enter a checklist prompt..." v={qTxt} set={setQTxt} />
            <Button type="submit" disabled={!qTxt.trim()}>Add question</Button>
          </form>
        </Card>
      )}
      {open && (
        <Modal t="New compliance checklist" btn="Create" dis={!title.trim()} close={() => setOpen(false)} ok={() => {
          if (!title.trim()) return;
          const cl = G.newChecklist({ title, description: desc });
          edit({ change: 'addChecklist', checklist: cl }); setSelId(cl.id); setTitle(''); setDesc(''); setOpen(false);
        }}>
          <F id="gov-new-cl-title" l="Title" af ph="e.g. RAGAGEP Verification" v={title} set={setTitle} />
          <F id="gov-new-cl-desc" l="Description" rows={2} ph="Regulatory citation or scope" v={desc} set={setDesc} />
        </Modal>
      )}
    </>
  );
}

export type QuickParkingLotProps = { entries: Entries; defaultNodeId?: string; defaultDeviationId?: string; defaultOwner?: string; onAdd: (item: G.ParkingItem) => void; onClose: () => void };

export function QuickParkingLot({ entries, defaultNodeId = '', defaultDeviationId = '', defaultOwner = '', onAdd, onClose }: QuickParkingLotProps) {
  const idx = useMemo(() => buildIndex(entries), [entries]), oid = useId(), d = useDraft(defaultNodeId, defaultDeviationId, defaultOwner);
  const submit = () => { const item = d.build(); if (item) { onAdd(item); onClose(); } };
  return (
    <Modal t="Quick parking lot" btn="Add item" dis={!d.text.trim()} ok={submit} close={onClose} onKey={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }}>
      <Owners id={oid} xs={G.governanceOf(entries).members} />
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

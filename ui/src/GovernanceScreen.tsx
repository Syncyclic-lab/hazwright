// Workshop Governance Pack UI: Parking Lot, Team & Attendance Matrix,
// P&ID Drawing Register, and OSHA 1910.119(e) Compliance Checklists.
// Also exports `QuickParkingLot`, a compact Dialog for Ctrl+Shift+N capture.
import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import {
  CHECKLIST_STATUS_LABELS,
  CHECKLIST_STATUSES,
  PARKING_CATEGORIES,
  PARKING_CATEGORY_LABELS,
  PARKING_STATUS_LABELS,
  PARKING_STATUSES,
  attendanceMatrix,
  checklistSummary,
  drawingByNode,
  governanceOf,
  newChecklist,
  newChecklistQuestion,
  newDrawing,
  newParkingItem,
  newSession,
  newTeamMember,
  openParkingCount,
  todayIsoDate,
  type Checklist,
  type ChecklistStatus,
  type GovernanceData,
  type GovernanceEdit,
  type ParkingCategory,
  type ParkingItem,
  type ParkingStatus,
} from './governance';
import { buildIndex, type Entries, type Entry } from './model';
import { Button, Dialog } from './ui';
import './governance.scss';

export type GovernanceTab = 'parking' | 'team' | 'drawings' | 'checklists';

const TAB_ORDER: { id: GovernanceTab; label: string; about: string }[] = [
  {
    id: 'parking',
    label: 'Parking Lot',
    about: 'Capture open questions, missing data, and off-topic follow-ups without slowing the workshop.',
  },
  {
    id: 'team',
    label: 'Team & Attendance',
    about: 'Maintain the PHA team roster, session log, and attendance matrix for audit records.',
  },
  {
    id: 'drawings',
    label: 'Drawings / P&IDs',
    about: 'Track controlled drawings, revisions, and which study nodes reference each sheet.',
  },
  {
    id: 'checklists',
    label: 'Checklists',
    about: 'Document OSHA 1910.119(e) human factors, facility siting, and previous incident reviews.',
  },
];

export type GovernanceScreenProps = {
  entries: Entries;
  /** Optional override when state is held outside `entries` (defaults to `governanceOf(entries)`). */
  data?: GovernanceData;
  /** Applies a governance edit (in Wave 2: `(edit) => send({ do: 'governance', edit })`). */
  onEdit: (edit: GovernanceEdit) => void;
  /** Optional callback to promote a parking lot item into a HAZOP recommendation on a node. */
  onPromoteToRecommendation?: (item: ParkingItem, nodeId?: string) => void;
  /** Optional callback to jump back to a node or deviation in the HAZOP worksheet. */
  onJumpToNode?: (nodeId: string, deviationId?: string) => void;
  initialTab?: GovernanceTab;
  undo?: string | null;
  onUndo?: () => void;
};

function labelOf(entry: Entry | undefined, fallback: string): string {
  return entry?.text.trim() || fallback;
}

export function GovernanceScreen({
  entries,
  data: dataProp,
  onEdit,
  onPromoteToRecommendation,
  onJumpToNode,
  initialTab = 'parking',
  undo,
  onUndo,
}: GovernanceScreenProps) {
  const [tab, setTab] = useState<GovernanceTab>(initialTab);
  const data = dataProp ?? governanceOf(entries);
  const index = useMemo(() => buildIndex(entries), [entries]);
  const openCount = useMemo(() => openParkingCount(data), [data]);
  const summary = useMemo(() => checklistSummary(data), [data]);
  const ownerListId = useId();
  const baseId = useId();

  const currentTab = TAB_ORDER.find((t) => t.id === tab) ?? TAB_ORDER[0]!;

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, idx: number) {
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (idx + 1) % TAB_ORDER.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = TAB_ORDER.length - 1;
    }
    if (nextIdx === null) return;
    event.preventDefault();
    const target = TAB_ORDER[nextIdx]!;
    setTab(target.id);
    document.getElementById(`${baseId}-tab-${target.id}`)?.focus();
  }

  function badgeFor(id: GovernanceTab): { text: string; highlight?: boolean } {
    switch (id) {
      case 'parking':
        return { text: String(openCount), highlight: openCount > 0 };
      case 'team':
        return { text: String(data.members.length) };
      case 'drawings':
        return { text: String(data.drawings.length) };
      case 'checklists':
        return { text: `${summary.answered}/${summary.total}` };
    }
  }

  return (
    <div className="gov-screen">
      <datalist id={ownerListId}>
        {data.members
          .filter((m) => m.name.trim())
          .map((m) => (
            <option key={m.id} value={m.name} />
          ))}
      </datalist>

      <div className="gov-nav" role="tablist" aria-label="Workshop governance">
        <h2>Governance</h2>
        {TAB_ORDER.map((item, idx) => {
          const badge = badgeFor(item.id);
          const selected = item.id === tab;
          return (
            <button
              key={item.id}
              id={`${baseId}-tab-${item.id}`}
              type="button"
              role="tab"
              className="gov-tab"
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${item.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTab(item.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              <span>{item.label}</span>
              <span className={`gov-tab-badge${badge.highlight ? ' is-open' : ''}`}>{badge.text}</span>
            </button>
          );
        })}
      </div>

      <main
        className="gov-page"
        role="tabpanel"
        id={`${baseId}-panel-${tab}`}
        aria-labelledby={`${baseId}-tab-${tab}`}
      >
        <div className="gov-inner">
          <header className="gov-head">
            <div>
              <h1>{currentTab.label}</h1>
              <p>{currentTab.about}</p>
            </div>
            {onUndo && (
              <Button disabled={!undo} onClick={onUndo}>
                {undo ? `Undo: ${undo}` : 'Nothing to undo'}
              </Button>
            )}
          </header>

          {tab === 'parking' && (
            <ParkingLotTab
              data={data}
              entries={entries}
              nodes={index.nodes}
              deviationsOf={(nodeId) => index.childrenOf(nodeId).filter((e) => e.kind === 'deviation')}
              ownerListId={ownerListId}
              onEdit={onEdit}
              onPromoteToRecommendation={onPromoteToRecommendation}
              onJumpToNode={onJumpToNode}
            />
          )}

          {tab === 'team' && <TeamAttendanceTab data={data} onEdit={onEdit} />}

          {tab === 'drawings' && (
            <DrawingsTab data={data} nodes={index.nodes} onEdit={onEdit} onJumpToNode={onJumpToNode} />
          )}

          {tab === 'checklists' && <ChecklistsTab data={data} summary={summary} onEdit={onEdit} />}
        </div>
      </main>
    </div>
  );
}

// =============================================================================
// Tab 1: Parking Lot
// =============================================================================

type ParkingLotTabProps = {
  data: GovernanceData;
  entries: Entries;
  nodes: Entry[];
  deviationsOf: (nodeId: string) => Entry[];
  ownerListId: string;
  onEdit: (edit: GovernanceEdit) => void;
  onPromoteToRecommendation?: (item: ParkingItem, nodeId?: string) => void;
  onJumpToNode?: (nodeId: string, deviationId?: string) => void;
};

function ParkingLotTab({
  data,
  entries,
  nodes,
  deviationsOf,
  ownerListId,
  onEdit,
  onPromoteToRecommendation,
  onJumpToNode,
}: ParkingLotTabProps) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState<ParkingCategory>('question');
  const [nodeId, setNodeId] = useState('');
  const [deviationId, setDeviationId] = useState('');
  const [owner, setOwner] = useState('');

  const [statusFilter, setStatusFilter] = useState<'all' | ParkingStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ParkingCategory>('all');
  const [nodeFilter, setNodeFilter] = useState('all');
  const [query, setQuery] = useState('');

  const [promoting, setPromoting] = useState<ParkingItem | null>(null);
  const [promoteNodeId, setPromoteNodeId] = useState('');

  const availableDeviations = nodeId ? deviationsOf(nodeId) : [];

  const counts = useMemo(() => {
    let open = 0;
    let resolved = 0;
    let promoted = 0;
    for (const item of data.parkingLot) {
      if (item.status === 'open') open++;
      else if (item.status === 'resolved') resolved++;
      else if (item.status === 'promoted') promoted++;
    }
    return { open, resolved, promoted, total: data.parkingLot.length };
  }, [data.parkingLot]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.parkingLot.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (nodeFilter === '__none__' && item.nodeId) return false;
      if (nodeFilter !== 'all' && nodeFilter !== '__none__' && item.nodeId !== nodeFilter) return false;
      if (q) {
        const hay = `${item.text} ${item.owner} ${item.resolution}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data.parkingLot, statusFilter, categoryFilter, nodeFilter, query]);

  function handleAdd() {
    const trimmed = text.trim();
    if (!trimmed) return;
    onEdit({
      change: 'addParkingItem',
      item: newParkingItem({
        text: trimmed,
        category,
        nodeId: nodeId || undefined,
        deviationId: deviationId || undefined,
        owner,
      }),
    });
    setText('');
  }

  function openPromoteDialog(item: ParkingItem) {
    setPromoting(item);
    setPromoteNodeId(item.nodeId && entries.has(item.nodeId) ? item.nodeId : (nodes[0]?.id ?? ''));
  }

  function confirmPromote() {
    if (!promoting) return;
    const targetNode = promoteNodeId || undefined;
    if (onPromoteToRecommendation) {
      onPromoteToRecommendation(promoting, targetNode);
    } else {
      onEdit({
        change: 'markPromoted',
        id: promoting.id,
        resolution: promoting.resolution || 'Promoted to recommendation',
      });
    }
    setPromoting(null);
  }

  return (
    <>
      <div className="gov-stats" aria-label="Parking lot summary">
        <div className={`gov-stat${counts.open > 0 ? ' is-warn' : ''}`}>
          <strong>{counts.open}</strong>
          <span>Open</span>
        </div>
        <div className="gov-stat is-success">
          <strong>{counts.resolved}</strong>
          <span>Resolved</span>
        </div>
        <div className="gov-stat is-accent">
          <strong>{counts.promoted}</strong>
          <span>Promoted</span>
        </div>
        <div className="gov-stat">
          <strong>{counts.total}</strong>
          <span>Total items</span>
        </div>
      </div>

      <section className="gov-card" aria-label="Quick add parking lot item">
        <div className="gov-card-head">
          <h2>Add parking lot item</h2>
          <small>Tip: press Ctrl+Shift+N from anywhere during a meeting to capture quickly.</small>
        </div>
        <form
          className="gov-form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            handleAdd();
          }}
        >
          <div className="gov-field grow">
            <label htmlFor="gov-pl-text">Item description</label>
            <input
              id="gov-pl-text"
              type="text"
              placeholder="e.g. Confirm PSV-104 set pressure with relief basis"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <div className="gov-field sm">
            <label htmlFor="gov-pl-cat">Category</label>
            <select
              id="gov-pl-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value as ParkingCategory)}
            >
              {PARKING_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {PARKING_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          {nodes.length > 0 && (
            <div className="gov-field md">
              <label htmlFor="gov-pl-node">Node</label>
              <select
                id="gov-pl-node"
                value={nodeId}
                onChange={(e) => {
                  setNodeId(e.target.value);
                  setDeviationId('');
                }}
              >
                <option value="">General (no node)</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {labelOf(n, '(unnamed node)')}
                  </option>
                ))}
              </select>
            </div>
          )}
          {availableDeviations.length > 0 && (
            <div className="gov-field md">
              <label htmlFor="gov-pl-dev">Deviation</label>
              <select id="gov-pl-dev" value={deviationId} onChange={(e) => setDeviationId(e.target.value)}>
                <option value="">Any deviation</option>
                {availableDeviations.map((d) => (
                  <option key={d.id} value={d.id}>
                    {labelOf(d, '(unnamed deviation)')}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="gov-field md">
            <label htmlFor="gov-pl-owner">Owner</label>
            <input
              id="gov-pl-owner"
              type="text"
              list={ownerListId}
              placeholder="Assignee"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            />
          </div>
          <Button type="submit" kind="primary" disabled={!text.trim()}>
            Add item
          </Button>
        </form>
      </section>

      <div className="gov-filters" role="search" aria-label="Filter parking lot items">
        <input
          type="search"
          aria-label="Search parking lot"
          placeholder="Search items, owners, or resolutions..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | ParkingStatus)}
        >
          <option value="all">All statuses</option>
          {PARKING_STATUSES.map((s) => (
            <option key={s} value={s}>
              {PARKING_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as 'all' | ParkingCategory)}
        >
          <option value="all">All categories</option>
          {PARKING_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {PARKING_CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
        <select aria-label="Filter by node" value={nodeFilter} onChange={(e) => setNodeFilter(e.target.value)}>
          <option value="all">All nodes</option>
          <option value="__none__">General (no node)</option>
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {labelOf(n, '(unnamed node)')}
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="gov-empty">
          {data.parkingLot.length === 0
            ? 'No parking lot items yet. Capture open questions above to keep workshop momentum.'
            : 'No parking lot items match the current filters.'}
        </div>
      ) : (
        <div className="gov-parking-list">
          {filtered.map((item) => {
            const nodeEntry = item.nodeId ? entries.get(item.nodeId) : undefined;
            const devEntry = item.deviationId ? entries.get(item.deviationId) : undefined;
            return (
              <article key={item.id} className={`gov-parking-item is-${item.status}`}>
                <div className="gov-parking-top">
                  <div className="gov-parking-text">
                    <div className="gov-meta-row">
                      <span className={`gov-pill cat-${item.category}`}>{PARKING_CATEGORY_LABELS[item.category]}</span>
                      <span className={`gov-pill status-${item.status}`}>{PARKING_STATUS_LABELS[item.status]}</span>
                      {nodeEntry &&
                        (onJumpToNode ? (
                          <button
                            type="button"
                            className="gov-node-link"
                            onClick={() => onJumpToNode(nodeEntry.id, devEntry?.id)}
                          >
                            {labelOf(nodeEntry, '(unnamed node)')}
                            {devEntry ? ` · ${labelOf(devEntry, '')}` : ''}
                          </button>
                        ) : (
                          <span>
                            {labelOf(nodeEntry, '(unnamed node)')}
                            {devEntry ? ` · ${labelOf(devEntry, '')}` : ''}
                          </span>
                        ))}
                      <span>Created {item.createdAt || '—'}</span>
                    </div>
                    <p>{item.text}</p>
                  </div>

                  <div className="gov-parking-actions">
                    {onPromoteToRecommendation && item.status !== 'promoted' && (
                      <Button onClick={() => openPromoteDialog(item)}>Promote to recommendation</Button>
                    )}
                    <Button
                      kind="danger"
                      aria-label={`Remove parking lot item: ${item.text}`}
                      onClick={() => onEdit({ change: 'removeParkingItem', id: item.id })}
                    >
                      Remove
                    </Button>
                  </div>
                </div>

                <div className="gov-parking-edit">
                  <div className="gov-field sm">
                    <label htmlFor={`pl-status-${item.id}`}>Status</label>
                    <select
                      id={`pl-status-${item.id}`}
                      value={item.status}
                      onChange={(e) =>
                        onEdit({
                          change: 'updateParkingItem',
                          id: item.id,
                          patch: { status: e.target.value as ParkingStatus },
                        })
                      }
                    >
                      {PARKING_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {PARKING_STATUS_LABELS[s]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="gov-field md">
                    <label htmlFor={`pl-owner-${item.id}`}>Owner</label>
                    <input
                      id={`pl-owner-${item.id}`}
                      type="text"
                      list={ownerListId}
                      value={item.owner}
                      placeholder="Unassigned"
                      onChange={(e) =>
                        onEdit({
                          change: 'updateParkingItem',
                          id: item.id,
                          patch: { owner: e.target.value },
                        })
                      }
                    />
                  </div>
                  <div className="gov-field grow">
                    <label htmlFor={`pl-res-${item.id}`}>Resolution / notes</label>
                    <input
                      id={`pl-res-${item.id}`}
                      type="text"
                      value={item.resolution}
                      placeholder="Record decision, answer, or follow-up"
                      onChange={(e) =>
                        onEdit({
                          change: 'updateParkingItem',
                          id: item.id,
                          patch: { resolution: e.target.value },
                        })
                      }
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {promoting && (
        <Dialog
          title="Promote to recommendation"
          primaryText="Promote"
          secondaryText="Cancel"
          onPrimary={confirmPromote}
          onSecondary={() => setPromoting(null)}
          onClose={() => setPromoting(null)}
        >
          <div className="gov-quick-form">
            <p>{promoting.text}</p>
            <div className="gov-field">
              <label htmlFor="gov-promote-node">Target node</label>
              <select
                id="gov-promote-node"
                data-autofocus
                value={promoteNodeId}
                onChange={(e) => setPromoteNodeId(e.target.value)}
              >
                <option value="">No specific node</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {labelOf(n, '(unnamed node)')}
                  </option>
                ))}
              </select>
            </div>
            <p className="gov-muted">
              This will pass the item to the recommendation handler and mark it as Promoted in the parking lot.
            </p>
          </div>
        </Dialog>
      )}
    </>
  );
}

// =============================================================================
// Tab 2: Team & Attendance Matrix
// =============================================================================

function TeamAttendanceTab({
  data,
  onEdit,
}: {
  data: GovernanceData;
  onEdit: (edit: GovernanceEdit) => void;
}) {
  const matrix = useMemo(() => attendanceMatrix(data), [data]);

  const [memberName, setMemberName] = useState('');
  const [memberRole, setMemberRole] = useState('');
  const [memberDiscipline, setMemberDiscipline] = useState('');
  const [memberCompany, setMemberCompany] = useState('');
  const [memberEmail, setMemberEmail] = useState('');

  const [sessionLabel, setSessionLabel] = useState('');
  const [sessionDate, setSessionDate] = useState(todayIsoDate);
  const [sessionNotes, setSessionNotes] = useState('');

  function handleAddMember() {
    if (!memberName.trim()) return;
    onEdit({
      change: 'addMember',
      member: newTeamMember({
        name: memberName,
        role: memberRole,
        discipline: memberDiscipline,
        company: memberCompany,
        email: memberEmail,
      }),
    });
    setMemberName('');
    setMemberRole('');
    setMemberDiscipline('');
    setMemberCompany('');
    setMemberEmail('');
  }

  function handleAddSession() {
    const label = sessionLabel.trim() || `Session ${data.sessions.length + 1}`;
    onEdit({
      change: 'addSession',
      session: newSession({ label, date: sessionDate, notes: sessionNotes }),
    });
    setSessionLabel('');
    setSessionNotes('');
  }

  return (
    <>
      <section className="gov-card" aria-label="Attendance matrix">
        <div className="gov-card-head">
          <h2>Attendance matrix</h2>
          <small>
            {data.members.length} team member{data.members.length === 1 ? '' : 's'} × {data.sessions.length} session
            {data.sessions.length === 1 ? '' : 's'}
          </small>
        </div>

        {data.members.length === 0 || data.sessions.length === 0 ? (
          <div className="gov-empty">
            Add at least one team member and one session below to record workshop attendance.
          </div>
        ) : (
          <div className="gov-table-scroll">
            <table className="gov-table gov-matrix">
              <thead>
                <tr>
                  <th className="sticky-col" scope="col">
                    Team member
                  </th>
                  {matrix.sessions.map((session) => (
                    <th key={session.id} className="session-col" scope="col">
                      {session.label || 'Untitled session'}
                      <small>{session.date || 'No date'}</small>
                    </th>
                  ))}
                  <th className="total-col" scope="col">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {matrix.members.map((member) => (
                  <tr key={member.id}>
                    <th className="sticky-col" scope="row">
                      {member.name || '(unnamed)'}
                      {(member.role || member.discipline) && (
                        <span className="member-sub">
                          {[member.role, member.discipline].filter(Boolean).join(' · ')}
                        </span>
                      )}
                    </th>
                    {matrix.sessions.map((session) => {
                      const checked = matrix.isPresent(member.id, session.id);
                      const sessionName = session.label || session.date || 'session';
                      return (
                        <td key={session.id} className="check-cell">
                          <label>
                            <input
                              type="checkbox"
                              checked={checked}
                              aria-label={`${member.name || 'Member'} attended ${sessionName}`}
                              onChange={(e) =>
                                onEdit({
                                  change: 'setAttendance',
                                  sessionId: session.id,
                                  memberId: member.id,
                                  present: e.target.checked,
                                })
                              }
                            />
                          </label>
                        </td>
                      );
                    })}
                    <td className="total-col">
                      {matrix.memberTotals[member.id] ?? 0}/{matrix.sessions.length}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th className="sticky-col" scope="row">
                    Present per session
                  </th>
                  {matrix.sessions.map((session) => (
                    <td key={session.id} className="total-col">
                      {matrix.sessionTotals[session.id] ?? 0}/{matrix.members.length}
                    </td>
                  ))}
                  <td className="total-col">—</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <section className="gov-card" aria-label="Team roster">
        <div className="gov-card-head">
          <h2>Team roster</h2>
          <small>Removing a member also removes their attendance ticks from sessions.</small>
        </div>

        <form
          className="gov-form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            handleAddMember();
          }}
        >
          <div className="gov-field grow">
            <label htmlFor="gov-mem-name">Name</label>
            <input
              id="gov-mem-name"
              type="text"
              placeholder="Full name"
              value={memberName}
              onChange={(e) => setMemberName(e.target.value)}
            />
          </div>
          <div className="gov-field md">
            <label htmlFor="gov-mem-role">Role</label>
            <input
              id="gov-mem-role"
              type="text"
              placeholder="Facilitator, Scribe, SME..."
              value={memberRole}
              onChange={(e) => setMemberRole(e.target.value)}
            />
          </div>
          <div className="gov-field md">
            <label htmlFor="gov-mem-disc">Discipline</label>
            <input
              id="gov-mem-disc"
              type="text"
              placeholder="Process, Ops, I&E..."
              value={memberDiscipline}
              onChange={(e) => setMemberDiscipline(e.target.value)}
            />
          </div>
          <div className="gov-field md">
            <label htmlFor="gov-mem-comp">Company</label>
            <input
              id="gov-mem-comp"
              type="text"
              placeholder="Organization"
              value={memberCompany}
              onChange={(e) => setMemberCompany(e.target.value)}
            />
          </div>
          <div className="gov-field md">
            <label htmlFor="gov-mem-email">Email</label>
            <input
              id="gov-mem-email"
              type="email"
              placeholder="name@example.com"
              value={memberEmail}
              onChange={(e) => setMemberEmail(e.target.value)}
            />
          </div>
          <Button type="submit" kind="primary" disabled={!memberName.trim()}>
            Add member
          </Button>
        </form>

        {data.members.length > 0 && (
          <div className="gov-table-scroll">
            <table className="gov-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Role</th>
                  <th scope="col">Discipline</th>
                  <th scope="col">Company</th>
                  <th scope="col">Email</th>
                  <th scope="col" className="narrow">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.members.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <input
                        type="text"
                        aria-label={`Member name ${member.name}`}
                        value={member.name}
                        onChange={(e) =>
                          onEdit({ change: 'updateMember', id: member.id, patch: { name: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Role for ${member.name}`}
                        value={member.role}
                        onChange={(e) =>
                          onEdit({ change: 'updateMember', id: member.id, patch: { role: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Discipline for ${member.name}`}
                        value={member.discipline}
                        onChange={(e) =>
                          onEdit({ change: 'updateMember', id: member.id, patch: { discipline: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Company for ${member.name}`}
                        value={member.company}
                        onChange={(e) =>
                          onEdit({ change: 'updateMember', id: member.id, patch: { company: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="email"
                        aria-label={`Email for ${member.name}`}
                        value={member.email}
                        onChange={(e) =>
                          onEdit({ change: 'updateMember', id: member.id, patch: { email: e.target.value } })
                        }
                      />
                    </td>
                    <td className="narrow">
                      <Button
                        kind="danger"
                        aria-label={`Remove ${member.name}`}
                        onClick={() => onEdit({ change: 'removeMember', id: member.id })}
                      >
                        Remove
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="gov-card" aria-label="Workshop sessions">
        <div className="gov-card-head">
          <h2>Sessions</h2>
          <small>Record each workshop day or review meeting.</small>
        </div>

        <form
          className="gov-form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            handleAddSession();
          }}
        >
          <div className="gov-field md">
            <label htmlFor="gov-sess-label">Session label</label>
            <input
              id="gov-sess-label"
              type="text"
              placeholder={`Session ${data.sessions.length + 1}`}
              value={sessionLabel}
              onChange={(e) => setSessionLabel(e.target.value)}
            />
          </div>
          <div className="gov-field sm">
            <label htmlFor="gov-sess-date">Date</label>
            <input
              id="gov-sess-date"
              type="date"
              value={sessionDate}
              onChange={(e) => setSessionDate(e.target.value)}
            />
          </div>
          <div className="gov-field grow">
            <label htmlFor="gov-sess-notes">Notes</label>
            <input
              id="gov-sess-notes"
              type="text"
              placeholder="Nodes covered, key decisions, or room details"
              value={sessionNotes}
              onChange={(e) => setSessionNotes(e.target.value)}
            />
          </div>
          <Button type="submit" kind="primary">
            Add session
          </Button>
        </form>

        {data.sessions.length > 0 && (
          <div className="gov-table-scroll">
            <table className="gov-table">
              <thead>
                <tr>
                  <th scope="col">Label</th>
                  <th scope="col">Date</th>
                  <th scope="col">Notes</th>
                  <th scope="col" className="narrow">
                    Present
                  </th>
                  <th scope="col" className="narrow">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.sessions.map((session) => (
                  <tr key={session.id}>
                    <td>
                      <input
                        type="text"
                        aria-label={`Session label ${session.label}`}
                        value={session.label}
                        onChange={(e) =>
                          onEdit({ change: 'updateSession', id: session.id, patch: { label: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="date"
                        aria-label={`Date for ${session.label}`}
                        value={session.date}
                        onChange={(e) =>
                          onEdit({ change: 'updateSession', id: session.id, patch: { date: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Notes for ${session.label}`}
                        value={session.notes}
                        onChange={(e) =>
                          onEdit({ change: 'updateSession', id: session.id, patch: { notes: e.target.value } })
                        }
                      />
                    </td>
                    <td className="narrow">{matrix.sessionTotals[session.id] ?? 0}</td>
                    <td className="narrow">
                      <Button
                        kind="danger"
                        aria-label={`Remove ${session.label || 'session'}`}
                        onClick={() => onEdit({ change: 'removeSession', id: session.id })}
                      >
                        Remove
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

// =============================================================================
// Tab 3: Drawings / P&IDs
// =============================================================================

function DrawingsTab({
  data,
  nodes,
  onEdit,
  onJumpToNode,
}: {
  data: GovernanceData;
  nodes: Entry[];
  onEdit: (edit: GovernanceEdit) => void;
  onJumpToNode?: (nodeId: string, deviationId?: string) => void;
}) {
  const [number, setNumber] = useState('');
  const [title, setTitle] = useState('');
  const [revision, setRevision] = useState('');
  const [date, setDate] = useState('');

  const byNode = useMemo(() => drawingByNode(data), [data]);
  const unlinkedNodes = useMemo(
    () => nodes.filter((n) => (byNode.get(n.id)?.length ?? 0) === 0),
    [nodes, byNode],
  );

  function handleAdd() {
    if (!number.trim()) return;
    onEdit({
      change: 'addDrawing',
      drawing: newDrawing({ number, title, revision, date }),
    });
    setNumber('');
    setTitle('');
    setRevision('');
    setDate('');
  }

  return (
    <>
      <div className="gov-stats" aria-label="Drawing register summary">
        <div className="gov-stat">
          <strong>{data.drawings.length}</strong>
          <span>Drawings</span>
        </div>
        <div className="gov-stat is-success">
          <strong>{nodes.length - unlinkedNodes.length}</strong>
          <span>Nodes covered</span>
        </div>
        <div className={`gov-stat${unlinkedNodes.length > 0 && nodes.length > 0 ? ' is-warn' : ''}`}>
          <strong>{unlinkedNodes.length}</strong>
          <span>Nodes without P&amp;ID</span>
        </div>
      </div>

      <section className="gov-card" aria-label="Add drawing">
        <div className="gov-card-head">
          <h2>Add drawing or document</h2>
          <small>Link each P&amp;ID or reference document to the study nodes it covers.</small>
        </div>

        <form
          className="gov-form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            handleAdd();
          }}
        >
          <div className="gov-field md">
            <label htmlFor="gov-drw-num">Drawing number</label>
            <input
              id="gov-drw-num"
              type="text"
              placeholder="e.g. PID-101"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
            />
          </div>
          <div className="gov-field grow">
            <label htmlFor="gov-drw-title">Title</label>
            <input
              id="gov-drw-title"
              type="text"
              placeholder="e.g. Feed Surge Drum & Pumps"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="gov-field sm">
            <label htmlFor="gov-drw-rev">Revision</label>
            <input
              id="gov-drw-rev"
              type="text"
              placeholder="Rev C"
              value={revision}
              onChange={(e) => setRevision(e.target.value)}
            />
          </div>
          <div className="gov-field sm">
            <label htmlFor="gov-drw-date">Date</label>
            <input id="gov-drw-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <Button type="submit" kind="primary" disabled={!number.trim()}>
            Add drawing
          </Button>
        </form>
      </section>

      {data.drawings.length === 0 ? (
        <div className="gov-empty">No drawings registered yet. Add P&amp;IDs or PFDs above to track revisions.</div>
      ) : (
        <section className="gov-card" aria-label="Drawing register">
          <div className="gov-card-head">
            <h2>Drawing register</h2>
          </div>
          <div className="gov-table-scroll">
            <table className="gov-table">
              <thead>
                <tr>
                  <th scope="col">Number</th>
                  <th scope="col">Title</th>
                  <th scope="col">Rev</th>
                  <th scope="col">Date</th>
                  <th scope="col">Assigned nodes</th>
                  <th scope="col" className="narrow">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.drawings.map((drawing) => (
                  <tr key={drawing.id}>
                    <td>
                      <input
                        type="text"
                        aria-label={`Drawing number ${drawing.number}`}
                        value={drawing.number}
                        onChange={(e) =>
                          onEdit({ change: 'updateDrawing', id: drawing.id, patch: { number: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Title for ${drawing.number}`}
                        value={drawing.title}
                        onChange={(e) =>
                          onEdit({ change: 'updateDrawing', id: drawing.id, patch: { title: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Revision for ${drawing.number}`}
                        value={drawing.revision}
                        onChange={(e) =>
                          onEdit({ change: 'updateDrawing', id: drawing.id, patch: { revision: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="date"
                        aria-label={`Date for ${drawing.number}`}
                        value={drawing.date}
                        onChange={(e) =>
                          onEdit({ change: 'updateDrawing', id: drawing.id, patch: { date: e.target.value } })
                        }
                      />
                    </td>
                    <td>
                      {nodes.length === 0 ? (
                        <span className="gov-muted">No study nodes yet</span>
                      ) : (
                        <div className="gov-node-checks">
                          {nodes.map((node) => {
                            const linked = drawing.nodeIds.includes(node.id);
                            return (
                              <label
                                key={node.id}
                                className={`gov-node-check${linked ? ' is-linked' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={linked}
                                  onChange={(e) =>
                                    onEdit({
                                      change: 'setDrawingNode',
                                      drawingId: drawing.id,
                                      nodeId: node.id,
                                      linked: e.target.checked,
                                    })
                                  }
                                />
                                <span>{labelOf(node, '(unnamed)')}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </td>
                    <td className="narrow">
                      <Button
                        kind="danger"
                        aria-label={`Remove drawing ${drawing.number}`}
                        onClick={() => onEdit({ change: 'removeDrawing', id: drawing.id })}
                      >
                        Remove
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {nodes.length > 0 && (
        <section className="gov-card" aria-label="Coverage by node">
          <div className="gov-card-head">
            <h2>Coverage by node</h2>
            <small>Nodes highlighted in amber have no assigned drawings yet.</small>
          </div>
          <div className="gov-coverage-grid">
            {nodes.map((node) => {
              const linked = byNode.get(node.id) ?? [];
              return (
                <div key={node.id} className={`gov-coverage-item${linked.length === 0 ? ' is-missing' : ''}`}>
                  {onJumpToNode ? (
                    <button type="button" className="gov-node-link" onClick={() => onJumpToNode(node.id)}>
                      {labelOf(node, '(unnamed node)')}
                    </button>
                  ) : (
                    <strong>{labelOf(node, '(unnamed node)')}</strong>
                  )}
                  <span>
                    {linked.length === 0
                      ? 'No drawings assigned'
                      : linked.map((d) => (d.revision ? `${d.number} (${d.revision})` : d.number)).join(', ')}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}

// =============================================================================
// Tab 4: Compliance Checklists
// =============================================================================

function ChecklistsTab({
  data,
  summary,
  onEdit,
}: {
  data: GovernanceData;
  summary: ReturnType<typeof checklistSummary>;
  onEdit: (edit: GovernanceEdit) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>(data.checklists[0]?.id ?? '');
  const [statusFilter, setStatusFilter] = useState<'all' | ChecklistStatus>('all');
  const [newQuestionText, setNewQuestionText] = useState('');
  const [addingChecklist, setAddingChecklist] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');

  const active: Checklist | undefined =
    data.checklists.find((c) => c.id === selectedId) ?? data.checklists[0];

  const activeCounts = active ? summary.byChecklist[active.id] : undefined;

  const visibleQuestions = useMemo(() => {
    if (!active) return [];
    if (statusFilter === 'all') return active.questions;
    return active.questions.filter((q) => q.status === statusFilter);
  }, [active, statusFilter]);

  function handleAddChecklist() {
    if (!newTitle.trim()) return;
    const checklist = newChecklist({ title: newTitle, description: newDescription });
    onEdit({ change: 'addChecklist', checklist });
    setSelectedId(checklist.id);
    setNewTitle('');
    setNewDescription('');
    setAddingChecklist(false);
  }

  function handleAddQuestion() {
    if (!active || !newQuestionText.trim()) return;
    onEdit({
      change: 'addChecklistQuestion',
      checklistId: active.id,
      question: newChecklistQuestion({ prompt: newQuestionText }),
    });
    setNewQuestionText('');
  }

  return (
    <>
      <div className="gov-stats" aria-label="Checklist compliance summary">
        <div className={`gov-stat${summary.percentComplete === 100 && summary.total > 0 ? ' is-success' : ' is-accent'}`}>
          <strong>{summary.percentComplete}%</strong>
          <span>
            Complete ({summary.answered}/{summary.total})
          </span>
        </div>
        <div className="gov-stat is-success">
          <strong>{summary.yes}</strong>
          <span>Yes</span>
        </div>
        <div className={`gov-stat${summary.no > 0 ? ' is-danger' : ''}`}>
          <strong>{summary.no}</strong>
          <span>No (findings)</span>
        </div>
        <div className="gov-stat">
          <strong>{summary.na}</strong>
          <span>N/A</span>
        </div>
        <div className={`gov-stat${summary.unanswered > 0 ? ' is-warn' : ''}`}>
          <strong>{summary.unanswered}</strong>
          <span>Unanswered</span>
        </div>
      </div>

      <div className="gov-progress-track" aria-label={`Overall checklist completion ${summary.percentComplete}%`}>
        <div
          className={`gov-progress-fill${summary.percentComplete === 100 && summary.total > 0 ? ' is-complete' : ''}`}
          style={{ width: `${summary.percentComplete}%` }}
        />
      </div>

      <div className="gov-checklist-tabs" role="group" aria-label="Select checklist">
        {data.checklists.map((checklist) => {
          const counts = summary.byChecklist[checklist.id];
          const isSelected = checklist.id === active?.id;
          return (
            <button
              key={checklist.id}
              type="button"
              className="gov-checklist-pill"
              aria-pressed={isSelected}
              onClick={() => setSelectedId(checklist.id)}
            >
              <strong>{checklist.title}</strong>
              <small>
                {counts ? `${counts.answered}/${counts.total} answered` : '0/0 answered'}
                {counts && counts.no > 0 ? ` · ${counts.no} No` : ''}
              </small>
            </button>
          );
        })}
        <Button onClick={() => setAddingChecklist(true)}>+ New checklist</Button>
      </div>

      {!active ? (
        <div className="gov-empty">No checklists yet. Create one to start tracking regulatory compliance items.</div>
      ) : (
        <section className="gov-card" aria-label={active.title}>
          <div className="gov-card-head">
            <div>
              <h2>{active.title}</h2>
              {active.description && <small>{active.description}</small>}
            </div>
            <div className="gov-parking-actions">
              <select
                aria-label="Filter checklist questions"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | ChecklistStatus)}
              >
                <option value="all">All ({activeCounts?.total ?? 0})</option>
                {CHECKLIST_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {CHECKLIST_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
              <Button
                kind="danger"
                onClick={() => {
                  const fallback = data.checklists.find((c) => c.id !== active.id)?.id ?? '';
                  onEdit({ change: 'removeChecklist', id: active.id });
                  setSelectedId(fallback);
                }}
              >
                Remove checklist
              </Button>
            </div>
          </div>

          {visibleQuestions.length === 0 ? (
            <div className="gov-empty">No questions match this filter.</div>
          ) : (
            <div className="gov-question-list">
              {visibleQuestions.map((question) => {
                const showRec = question.status === 'no' || Boolean(question.recommendationText);
                return (
                  <article key={question.id} className={`gov-question status-${question.status}`}>
                    <div className="gov-question-head">
                      <p>{question.prompt}</p>
                      <div className="gov-status-group" role="group" aria-label={`Status for: ${question.prompt}`}>
                        {CHECKLIST_STATUSES.map((status) => (
                          <button
                            key={status}
                            type="button"
                            className={`val-${status}`}
                            aria-pressed={question.status === status}
                            onClick={() =>
                              onEdit({
                                change: 'updateChecklistQuestion',
                                checklistId: active.id,
                                questionId: question.id,
                                patch: { status },
                              })
                            }
                          >
                            {CHECKLIST_STATUS_LABELS[status]}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="gov-question-fields">
                      <div className="gov-field">
                        <label htmlFor={`cl-notes-${question.id}`}>Notes</label>
                        <textarea
                          id={`cl-notes-${question.id}`}
                          rows={2}
                          value={question.notes}
                          placeholder="Evidence reviewed, observations, or justification"
                          onChange={(e) =>
                            onEdit({
                              change: 'updateChecklistQuestion',
                              checklistId: active.id,
                              questionId: question.id,
                              patch: { notes: e.target.value },
                            })
                          }
                        />
                      </div>
                      {showRec && (
                        <div className="gov-field">
                          <label htmlFor={`cl-rec-${question.id}`}>Recommendation text</label>
                          <textarea
                            id={`cl-rec-${question.id}`}
                            rows={2}
                            value={question.recommendationText ?? ''}
                            placeholder="Recommended follow-up action for this finding"
                            onChange={(e) =>
                              onEdit({
                                change: 'updateChecklistQuestion',
                                checklistId: active.id,
                                questionId: question.id,
                                patch: { recommendationText: e.target.value || null },
                              })
                            }
                          />
                        </div>
                      )}
                    </div>

                    <div className="gov-parking-actions">
                      <Button
                        kind="subtle"
                        aria-label={`Remove question: ${question.prompt}`}
                        onClick={() =>
                          onEdit({
                            change: 'removeChecklistQuestion',
                            checklistId: active.id,
                            questionId: question.id,
                          })
                        }
                      >
                        Remove question
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          <form
            className="gov-form-grid"
            onSubmit={(e) => {
              e.preventDefault();
              handleAddQuestion();
            }}
          >
            <div className="gov-field grow">
              <label htmlFor="gov-cl-new-q">Add question to {active.title}</label>
              <input
                id="gov-cl-new-q"
                type="text"
                placeholder="Enter a checklist prompt..."
                value={newQuestionText}
                onChange={(e) => setNewQuestionText(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={!newQuestionText.trim()}>
              Add question
            </Button>
          </form>
        </section>
      )}

      {addingChecklist && (
        <Dialog
          title="New compliance checklist"
          primaryText="Create"
          secondaryText="Cancel"
          primaryDisabled={!newTitle.trim()}
          onPrimary={handleAddChecklist}
          onSecondary={() => setAddingChecklist(false)}
          onClose={() => setAddingChecklist(false)}
        >
          <div className="gov-quick-form">
            <div className="gov-field">
              <label htmlFor="gov-new-cl-title">Title</label>
              <input
                id="gov-new-cl-title"
                data-autofocus
                type="text"
                placeholder="e.g. RAGAGEP Verification"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </div>
            <div className="gov-field">
              <label htmlFor="gov-new-cl-desc">Description</label>
              <textarea
                id="gov-new-cl-desc"
                rows={2}
                placeholder="Regulatory citation or scope"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
              />
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}

// =============================================================================
// QuickParkingLot — compact Ctrl+Shift+N dialog for mid-meeting capture
// =============================================================================

export type QuickParkingLotProps = {
  entries: Entries;
  defaultNodeId?: string;
  defaultDeviationId?: string;
  defaultOwner?: string;
  onAdd: (item: ParkingItem) => void;
  onClose: () => void;
};

/**
 * Compact dialog designed to open with Ctrl+Shift+N so scribes can drop a
 * question, missing datum, or follow-up into the parking lot without leaving
 * the active HAZOP/LOPA row.
 */
export function QuickParkingLot({
  entries,
  defaultNodeId = '',
  defaultDeviationId = '',
  defaultOwner = '',
  onAdd,
  onClose,
}: QuickParkingLotProps) {
  const index = useMemo(() => buildIndex(entries), [entries]);
  const gov = governanceOf(entries);
  const ownerListId = useId();

  const [text, setText] = useState('');
  const [category, setCategory] = useState<ParkingCategory>('question');
  const [nodeId, setNodeId] = useState(defaultNodeId);
  const [deviationId, setDeviationId] = useState(defaultDeviationId);
  const [owner, setOwner] = useState(defaultOwner);

  const deviations = nodeId ? index.childrenOf(nodeId).filter((e) => e.kind === 'deviation') : [];

  function submit() {
    const trimmed = text.trim();
    if (!trimmed) return;
    onAdd(
      newParkingItem({
        text: trimmed,
        category,
        nodeId: nodeId || undefined,
        deviationId: deviationId || undefined,
        owner,
      }),
    );
    onClose();
  }

  return (
    <Dialog
      title="Quick parking lot"
      primaryText="Add item"
      secondaryText="Cancel"
      primaryDisabled={!text.trim()}
      onPrimary={submit}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div
        className="gov-quick-form"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <datalist id={ownerListId}>
          {gov.members
            .filter((m) => m.name.trim())
            .map((m) => (
              <option key={m.id} value={m.name} />
            ))}
        </datalist>

        <div className="gov-field">
          <label htmlFor="quick-pl-text">Question, missing data, or action</label>
          <textarea
            id="quick-pl-text"
            data-autofocus
            rows={3}
            placeholder="Capture it now and return later..."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>

        <div className="gov-quick-row">
          <div className="gov-field">
            <label htmlFor="quick-pl-cat">Category</label>
            <select
              id="quick-pl-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value as ParkingCategory)}
            >
              {PARKING_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {PARKING_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div className="gov-field">
            <label htmlFor="quick-pl-owner">Owner</label>
            <input
              id="quick-pl-owner"
              type="text"
              list={ownerListId}
              placeholder="Optional"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            />
          </div>
        </div>

        {index.nodes.length > 0 && (
          <div className="gov-quick-row">
            <div className="gov-field">
              <label htmlFor="quick-pl-node">Node</label>
              <select
                id="quick-pl-node"
                value={nodeId}
                onChange={(e) => {
                  setNodeId(e.target.value);
                  setDeviationId('');
                }}
              >
                <option value="">General (no node)</option>
                {index.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {labelOf(n, '(unnamed node)')}
                  </option>
                ))}
              </select>
            </div>
            {deviations.length > 0 && (
              <div className="gov-field">
                <label htmlFor="quick-pl-dev">Deviation</label>
                <select id="quick-pl-dev" value={deviationId} onChange={(e) => setDeviationId(e.target.value)}>
                  <option value="">Any deviation</option>
                  {deviations.map((d) => (
                    <option key={d.id} value={d.id}>
                      {labelOf(d, '(unnamed deviation)')}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        <p className="gov-muted">Press Ctrl+Enter to save, or Esc to cancel.</p>
      </div>
    </Dialog>
  );
}

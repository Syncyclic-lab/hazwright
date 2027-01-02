// The Prep screen's work: Pre-PHA Preparation workspace (Gate 5 A23).
// Covers study scope/boundaries, bulk node setup (name, type, design intent, conditions, P&IDs),
// PSI readiness checklist (with one-click gap -> Parking Lot), prior PHA actions/incidents/MOCs,
// the team list, and a "Ready to meet" gate checklist.
import { useMemo, useState, type KeyboardEvent } from 'react';
import { newId } from '../study/columns';
import { NODE_TYPE_KEY, setupOf as hazopOf } from '../study/hazop';
import { buildIndex, DEFAULT_DEVIATIONS } from '../study/model';
import { pidStudioOf } from '../pid/pid-studio';
import {
  computePrepReadiness,
  editPrepAction,
  logPsiGapAction,
  markReadyAction,
  PREP_NODE_CONDITIONS_KEY,
  PREP_NODE_PID_KEY,
  prepNodeField,
  prepOf,
  psiGapLogged,
  readPrepNodeValue,
  type PrepData,
  type PrepPsiItem,
  type PsiStatus,
} from './prep';
import {
  ATTENDEE_DISCIPLINES,
  sessionsOf,
  type AttendeeDiscipline,
} from '../study/session-log';
import { editTeamAction, teamOf, type StudyMember } from '../study/study-details';
import { baselineOf } from '../study/baseline';
import {
  addPriorAction,
  editPriorAction,
  fillFromLastStudyAction,
  missingFromLastStudy,
  PRIOR_KIND_NAMES,
  priorRows,
  removePriorAction,
  statusChoices,
  type NewPrior,
  type PriorItemKind,
} from '../study/prior';
import { SettingsExpander, SettingsGroup } from '../shared/SettingsCard';
import type { SetupProps } from './Setup';
import { Button } from '../shared/ui';

/** Enter and Escape leave the box, which saves the words, as in every other box. */
const leaveBox = (e: KeyboardEvent<HTMLInputElement>) => {
  if (!e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === 'Escape')) e.currentTarget.blur();
};

export type PrepWorkProps = Omit<SetupProps, 'files'> & { onOpenPidStudio?: () => void };

export function PrepWorkTab({ entries, send, change, onOpenPidStudio }: PrepWorkProps) {
  const prep = useMemo(() => prepOf(entries), [entries]);
  const team = useMemo(() => teamOf(entries), [entries]);
  const sessions = sessionsOf(entries);
  const priors = useMemo(() => priorRows(entries), [entries]);
  const hasLastStudy = baselineOf(entries) !== null;
  const toFill = useMemo(() => missingFromLastStudy(entries).length, [entries]);
  const index = useMemo(() => buildIndex(entries), [entries]);
  const hazop = useMemo(() => hazopOf(entries), [entries]);
  const pidData = useMemo(() => pidStudioOf(entries), [entries]);
  const readiness = useMemo(() => computePrepReadiness(prep, entries, pidData, hazop), [prep, entries, pidData, hazop]);
  const drawingField = useMemo(() => prepNodeField(hazop, 'drawing'), [hazop]);
  const conditionsField = useMemo(() => prepNodeField(hazop, 'conditions'), [hazop]);

  // Bulk Add Node form
  const [nodeName, setNodeName] = useState('');
  const [nodeTypeId, setNodeTypeId] = useState(hazop.nodeTypes[0]?.id ?? '');
  const [nodeIntent, setNodeIntent] = useState('');
  const [nodePids, setNodePids] = useState('');
  const [nodeConds, setNodeConds] = useState('');

  // Add PSI document row
  const [psiLabel, setPsiLabel] = useState('');
  // Add prior item
  const [priorKind, setPriorKind] = useState<PriorItemKind>('action');
  const [priorRef, setPriorRef] = useState('');
  const [priorSummary, setPriorSummary] = useState('');
  const [priorNodeId, setPriorNodeId] = useState('');
  // Add team member
  const [memberName, setMemberName] = useState('');
  const [memberRole, setMemberRole] = useState('');
  const [memberDisc, setMemberDisc] = useState<AttendeeDiscipline>('Engineering');
  const [memberCompany, setMemberCompany] = useState('');
  // Toast note inside prep tab
  const [note, setNote] = useState('');

  /** One change to the prep record as it is when the change is saved, not as it was last drawn. */
  const patchPrep = (edit: (latest: PrepData) => Partial<PrepData>) => change((latest) => editPrepAction(latest, edit));
  const saveText = (field: 'scope' | 'boundaries' | 'operatingModes', text: string) => patchPrep(() => ({ [field]: text }));
  const editTeam = (edit: (team: StudyMember[]) => StudyMember[]) => change((latest) => editTeamAction(latest, edit));
  const patchPsi = (id: string, part: Partial<PrepPsiItem>) =>
    patchPrep((p) => ({ psiChecklist: p.psiChecklist.map((x) => (x.id === id ? { ...x, ...part } : x)) }));

  const ensureNodeFieldId = (kind: 'drawing' | 'conditions'): string => {
    const existing = kind === 'drawing' ? drawingField : conditionsField;
    if (existing) return existing.id;
    const id = kind === 'drawing' ? 'drawing' : 'conditions';
    const name = kind === 'drawing' ? 'P&ID Drawings' : 'Design Conditions';
    const nextFields = [
      ...hazop.nodeFields,
      { id, name, type: 'text' as const, choices: [], width: 'normal' as const, hidden: false, builtin: false },
    ];
    send({ do: 'hazop', edit: { change: 'nodeFields', fields: nextFields } });
    return id;
  };

  const writeNodePrepField = (nodeId: string, kind: 'drawing' | 'conditions', value: string) => {
    const legacyKey = kind === 'drawing' ? PREP_NODE_PID_KEY : PREP_NODE_CONDITIONS_KEY;
    const existing = kind === 'drawing' ? drawingField : conditionsField;
    if (!existing && !value.trim()) {
      send({ do: 'setValues', id: nodeId, values: { [legacyKey]: '' } });
      return;
    }
    const fieldId = existing ? existing.id : ensureNodeFieldId(kind);
    send({ do: 'setValues', id: nodeId, values: { [`col.${fieldId}`]: value, [legacyKey]: '' } });
  };

  const addPreppedNode = () => {
    const trimmed = nodeName.trim();
    if (!trimmed) return;
    const type = hazop.nodeTypes.find((t) => t.id === nodeTypeId) ?? hazop.nodeTypes[0];
    const deviations = type?.deviations?.length ? type.deviations : DEFAULT_DEVIATIONS;
    const pidText = nodePids.trim();
    const condText = nodeConds.trim();
    // Ensure real node fields exist before writing values when the user supplied drawings or conditions.
    const nextFields = [...hazop.nodeFields];
    let drawingId = drawingField?.id;
    let conditionsId = conditionsField?.id;
    let fieldsChanged = false;
    if (pidText && !drawingId) {
      drawingId = 'drawing';
      nextFields.push({ id: drawingId, name: 'P&ID Drawings', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false });
      fieldsChanged = true;
    }
    if (condText && !conditionsId) {
      conditionsId = 'conditions';
      nextFields.push({ id: conditionsId, name: 'Design Conditions', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false });
      fieldsChanged = true;
    }
    if (fieldsChanged) {
      send({ do: 'hazop', edit: { change: 'nodeFields', fields: nextFields } });
    }
    send(
      { do: 'addNode', name: trimmed, intent: nodeIntent.trim(), deviations, values: type ? { [NODE_TYPE_KEY]: type.id } : {} },
      (patch) => {
        const added = patch.changes.find((c) => !c.before && c.after?.kind === 'node')?.after;
        if (added && (pidText || condText)) {
          const vals: Record<string, string> = {};
          if (pidText && drawingId) vals[`col.${drawingId}`] = pidText;
          if (condText && conditionsId) vals[`col.${conditionsId}`] = condText;
          send({ do: 'setValues', id: added.id, values: vals });
        }
      },
    );
    setNodeName('');
    setNodeIntent('');
    setNodePids('');
    setNodeConds('');
    setNote(`Added node “${trimmed}” with ${deviations.length} deviations.`);
  };

  const logPsiGap = (item: PrepPsiItem) => {
    change((latest) => logPsiGapAction(latest, item.id));
    setNote(`Sent PSI gap “${item.label}” to Parking Lot & PSI Gaps.`);
  };

  const uploadedPids = pidData.documents.map((d) => d.name);

  return (
    <div className="prep-setup">
      <div className="prep-kpi-bar" aria-label="Pre-PHA readiness overview">
        <div className="prep-kpi">
          <strong>{readiness.nodeCount}</strong>
          <span>Nodes ({readiness.nodesWithIntent} with intent)</span>
        </div>
        <div className="prep-kpi">
          <strong>{readiness.pidDocCount}</strong>
          <span>P&amp;IDs uploaded ({readiness.nodesWithPidRef} nodes linked)</span>
        </div>
        <div className={`prep-kpi${readiness.psiGaps > 0 ? ' is-warn' : ''}`}>
          <strong>
            {readiness.psiReady}/{readiness.psiTotal}
          </strong>
          <span>PSI ready{readiness.psiGaps > 0 ? ` · ${readiness.psiGaps} gap${readiness.psiGaps === 1 ? '' : 's'}` : ''}</span>
        </div>
        <div className="prep-kpi">
          <strong>
            {readiness.teamConfirmed}/{readiness.teamTotal}
          </strong>
          <span>Team confirmed</span>
        </div>
        <div className={`prep-kpi${readiness.percent === 100 ? ' is-ok' : ''}`}>
          <strong>{readiness.percent}%</strong>
          <span>Ready to meet ({readiness.readyDone}/{readiness.readyTotal})</span>
        </div>
      </div>

      {note && (
        <p className="prep-note" role="status">
          {note}
        </p>
      )}

      <SettingsGroup title="1. Study scope, boundaries & operating modes">
        <SettingsExpander
          title="Scope & battery limits"
          about="Define what is inside the PHA study boundary, what is excluded, and which operating modes will be evaluated."
          state={prep.scope.trim() ? 'Defined' : 'Not set'}
          open
        >
          <div className="prep-form-grid">
            <label>
              <span>Study scope &amp; objectives</span>
              <textarea
                rows={2}
                aria-label="Study scope and objectives"
                placeholder="e.g. Full HAZOP + LOPA of Unit 100 Gas Compression & Suction Drum V-101..."
                defaultValue={prep.scope}
                key={`scope:${prep.scope}`}
                onBlur={(e) => e.target.value !== prep.scope && saveText('scope', e.target.value)}
              />
            </label>
            <label>
              <span>Physical boundaries / battery limits</span>
              <textarea
                rows={2}
                aria-label="Physical boundaries"
                placeholder="e.g. From inlet ESD valve XV-101 flange to compressor K-101 discharge check valve..."
                defaultValue={prep.boundaries}
                key={`bounds:${prep.boundaries}`}
                onBlur={(e) => e.target.value !== prep.boundaries && saveText('boundaries', e.target.value)}
              />
            </label>
            <label className="prep-span-2">
              <span>Operating modes covered</span>
              <input
                type="text"
                aria-label="Operating modes covered"
                placeholder="Normal operation, Startup, Shutdown, Turnaround, Emergency"
                defaultValue={prep.operatingModes}
                key={`modes:${prep.operatingModes}`}
                onBlur={(e) => e.target.value !== prep.operatingModes && saveText('operatingModes', e.target.value)}
              />
            </label>
          </div>
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="2. Bulk node setup, design intent & P&IDs">
        <SettingsExpander
          title="Nodes & P&ID preparation grid"
          about="Pre-build every study node with its design intent, design conditions, and P&ID drawing numbers before the PHA meeting starts."
          state={`${readiness.nodeCount} node${readiness.nodeCount === 1 ? '' : 's'}`}
          open
        >
          <div className="prep-node-toolbar">
            <span>
              Uploaded P&amp;IDs: <strong>{uploadedPids.length ? uploadedPids.join(', ') : 'None yet'}</strong>
            </span>
            {onOpenPidStudio && (
              <Button kind="subtle" onClick={onOpenPidStudio}>
                Upload and mark up P&amp;IDs
              </Button>
            )}
          </div>

          <div className="prep-table-wrap">
            <table className="prep-table">
              <thead>
                <tr>
                  <th style={{ width: 42 }}>#</th>
                  <th style={{ minWidth: 160 }}>Node name</th>
                  <th style={{ minWidth: 220 }}>Design intent</th>
                  <th style={{ minWidth: 140 }}>P&amp;ID drawings</th>
                  <th style={{ minWidth: 150 }}>Design conditions</th>
                  <th style={{ width: 72 }}>Devs</th>
                </tr>
              </thead>
              <tbody>
                {index.nodes.map((n, i) => {
                  const devCount = index.childrenOf(n.id).filter((c) => c.kind === 'deviation').length;
                  const pidVal = readPrepNodeValue(n, hazop, 'drawing');
                  const condVal = readPrepNodeValue(n, hazop, 'conditions');
                  return (
                    <tr key={n.id}>
                      <td className="prep-num">{i + 1}</td>
                      <td>
                        <input
                          type="text"
                          aria-label={`Node ${i + 1} name`}
                          defaultValue={n.text}
                          key={`nm:${n.id}:${n.text}`}
                          onBlur={(e) => e.target.value !== n.text && send({ do: 'setText', id: n.id, field: 'text', value: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          aria-label={`Node ${i + 1} design intent`}
                          placeholder="Enter design intent…"
                          defaultValue={n.detail}
                          key={`in:${n.id}:${n.detail}`}
                          onBlur={(e) => e.target.value !== n.detail && send({ do: 'setText', id: n.id, field: 'detail', value: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          list="prep-uploaded-pids"
                          aria-label={`Node ${i + 1} P&ID drawings`}
                          placeholder="e.g. DWG-100-PID-01"
                          defaultValue={pidVal}
                          key={`pd:${n.id}:${pidVal}`}
                          onBlur={(e) =>
                            e.target.value !== pidVal && writeNodePrepField(n.id, 'drawing', e.target.value)
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          aria-label={`Node ${i + 1} design conditions`}
                          placeholder="e.g. 250 psig / 180 °F"
                          defaultValue={condVal}
                          key={`cd:${n.id}:${condVal}`}
                          onBlur={(e) =>
                            e.target.value !== condVal && writeNodePrepField(n.id, 'conditions', e.target.value)
                          }
                        />
                      </td>
                      <td className="prep-num">{devCount}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <datalist id="prep-uploaded-pids">
            {uploadedPids.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>

          <form
            className="prep-add-node-form"
            onSubmit={(e) => {
              e.preventDefault();
              addPreppedNode();
            }}
          >
            <input
              type="text"
              aria-label="New prep node name"
              placeholder="New node name (e.g. Feed Heater E-201)"
              value={nodeName}
              onChange={(e) => setNodeName(e.target.value)}
            />
            <select
              aria-label="New prep node type"
              value={nodeTypeId}
              onChange={(e) => setNodeTypeId(e.target.value)}
            >
              {hazop.nodeTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  Type: {t.name} ({t.deviations.length} devs)
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label="New prep node design intent"
              placeholder="Design intent"
              value={nodeIntent}
              onChange={(e) => setNodeIntent(e.target.value)}
            />
            <input
              type="text"
              list="prep-uploaded-pids"
              aria-label="New prep node P&ID"
              placeholder="P&ID drawing(s)"
              value={nodePids}
              onChange={(e) => setNodePids(e.target.value)}
            />
            <input
              type="text"
              aria-label="New prep node conditions"
              placeholder="Design P / T"
              value={nodeConds}
              onChange={(e) => setNodeConds(e.target.value)}
            />
            <Button kind="primary" type="submit" disabled={!nodeName.trim()}>
              + Add node
            </Button>
          </form>
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="3. Process Safety Information (PSI) readiness">
        <SettingsExpander
          title="PSI document checklist"
          about="Track required OSHA 1910.119 / CCPS Process Safety Information packages and push missing gaps straight to the Parking Lot."
          state={`${readiness.psiReady}/${readiness.psiTotal} ready${readiness.psiGaps ? ` · ${readiness.psiGaps} gap` : ''}`}
          open
        >
          <div className="prep-table-wrap">
            <table className="prep-table">
              <thead>
                <tr>
                  <th>PSI package</th>
                  <th style={{ width: 118 }}>Status</th>
                  <th style={{ width: 280 }}>Doc / Rev</th>
                  <th style={{ width: 115 }}>Owner</th>
                  <th style={{ width: 130 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {prep.psiChecklist.map((item) => (
                  <tr key={item.id} className={item.status === 'gap' ? 'is-gap' : item.status === 'ready' ? 'is-ready' : undefined}>
                    <td>{item.label}</td>
                    <td>
                      <select
                        aria-label={`PSI status for ${item.label}`}
                        value={item.status}
                        onChange={(e) =>
                          patchPsi(item.id, { status: e.target.value as PsiStatus })
                        }
                      >
                        <option value="pending">Pending</option>
                        <option value="ready">Ready</option>
                        <option value="gap">Missing / Gap</option>
                        <option value="na">N/A</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Reference document for ${item.label}`}
                        placeholder="Doc # / Rev"
                        defaultValue={item.refDoc}
                        key={`ref:${item.id}:${item.refDoc}`}
                        onBlur={(e) =>
                          e.target.value !== item.refDoc &&
                          patchPsi(item.id, { refDoc: e.target.value })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        aria-label={`Owner for ${item.label}`}
                        placeholder="Owner"
                        defaultValue={item.owner}
                        key={`own:${item.id}:${item.owner}`}
                        onBlur={(e) =>
                          e.target.value !== item.owner &&
                          patchPsi(item.id, { owner: e.target.value })
                        }
                      />
                    </td>
                    <td>
                      {item.status === 'gap' ? (
                        <Button kind="subtle" disabled={psiGapLogged(sessions, item)} onClick={() => logPsiGap(item)}>
                          {psiGapLogged(sessions, item) ? 'Logged' : 'Log PSI Gap'}
                        </Button>
                      ) : (
                        <span className="prep-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form
            className="prep-inline-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (!psiLabel.trim()) return;
              const added: PrepPsiItem = { id: newId(), label: psiLabel.trim(), status: 'pending', refDoc: '', owner: '', notes: '' };
              patchPrep((p) => ({ psiChecklist: [...p.psiChecklist, added] }));
              setPsiLabel('');
            }}
          >
            <input
              type="text"
              aria-label="Add custom PSI package"
              placeholder="Add custom PSI document (e.g. Flare header hydraulic model)…"
              value={psiLabel}
              onChange={(e) => setPsiLabel(e.target.value)}
            />
            <Button kind="subtle" type="submit" disabled={!psiLabel.trim()}>
              + Add PSI item
            </Button>
          </form>
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="4. Prior PHA actions, incidents & MOCs">
        <SettingsExpander
          title="Historical items to review"
          about="Recommendations of the last PHA, past incidents, and MOCs since then. The Revalidation screen and the report show these same lists."
          state={`${priors.length} item${priors.length === 1 ? '' : 's'}`}
        >
          <div className="prep-fill">
            <Button
              disabled={!toFill}
              onClick={() => {
                change(fillFromLastStudyAction);
                setNote(`Added ${toFill} ${toFill === 1 ? 'recommendation' : 'recommendations'} from the last study.`);
              }}
            >
              Fill from last study
            </Button>
            <span className="prep-muted">
              {!hasLastStudy
                ? 'Load the last study on the Revalidation screen first.'
                : toFill
                  ? `Adds ${toFill} ${toFill === 1 ? 'recommendation' : 'recommendations'} with the status each had.`
                  : 'Every recommendation of the last study is on the list.'}
            </span>
          </div>
          <form
            className="prep-inline-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (!priorSummary.trim()) return;
              const added: NewPrior = { id: newId(), kind: priorKind, number: priorRef, title: priorSummary, nodeId: priorNodeId };
              change((latest) => addPriorAction(latest, added));
              setPriorRef('');
              setPriorSummary('');
            }}
          >
            <select aria-label="Prior item type" value={priorKind} onChange={(e) => setPriorKind(e.target.value as PriorItemKind)}>
              <option value="action">Prior recommendation</option>
              <option value="incident">Past incident / near-miss</option>
              <option value="moc">MOC since last PHA</option>
            </select>
            <input
              type="text"
              aria-label="Prior item reference code"
              placeholder="Ref # (e.g. MOC-2025-12)"
              value={priorRef}
              onChange={(e) => setPriorRef(e.target.value)}
              style={{ maxWidth: 160 }}
            />
            <input
              type="text"
              aria-label="Prior item summary"
              placeholder="Summary of item to verify during workshop…"
              value={priorSummary}
              onChange={(e) => setPriorSummary(e.target.value)}
            />
            <select aria-label="Prior item node" value={priorNodeId} onChange={(e) => setPriorNodeId(e.target.value)}>
              <option value="">Any node</option>
              {index.nodes.map((n, i) => (
                <option key={n.id} value={n.id}>
                  Node {i + 1}: {n.text}
                </option>
              ))}
            </select>
            <Button kind="primary" type="submit" disabled={!priorSummary.trim()}>
              + Add
            </Button>
          </form>

          {priors.length > 0 && (
            <ul className="prep-card-list">
              {priors.map((item) => (
                <li key={`${item.kind}:${item.id}`} className="prep-card-row">
                  <span className={`prep-pill kind-${item.kind}`}>{PRIOR_KIND_NAMES[item.kind]}</span>
                  <input
                    type="text"
                    className="prep-card-number"
                    aria-label={`Number of ${item.title}`}
                    placeholder="Ref #"
                    defaultValue={item.number}
                    key={`no:${item.number}`}
                    onBlur={(e) => {
                      const number = e.target.value.trim();
                      if (number !== item.number) change((latest) => editPriorAction(latest, item, { number }));
                    }}
                    onKeyDown={leaveBox}
                  />
                  <input
                    type="text"
                    className="prep-card-text"
                    aria-label={`Summary of ${item.title}`}
                    defaultValue={item.title}
                    key={`ti:${item.title}`}
                    onBlur={(e) => {
                      const title = e.target.value.trim();
                      if (!title) e.target.value = item.title; // Remove takes a line off; an empty box does not.
                      else if (title !== item.title) change((latest) => editPriorAction(latest, item, { title }));
                    }}
                    onKeyDown={leaveBox}
                  />
                  <select
                    aria-label={`Node for ${item.title}`}
                    value={item.nodeIds.length > 1 ? 'several' : (item.nodeIds[0] ?? '')}
                    onChange={(e) => {
                      const nodeId = e.target.value;
                      change((latest) => editPriorAction(latest, item, { nodeId }));
                    }}
                  >
                    <option value="">Any node</option>
                    {item.nodeIds.length > 1 && (
                      <option value="several" disabled>
                        {item.nodeIds.length} nodes
                      </option>
                    )}
                    {index.nodes.map((n, i) => (
                      <option key={n.id} value={n.id}>
                        Node {i + 1}: {n.text}
                      </option>
                    ))}
                  </select>
                  {item.lastStatus && <span className="prep-muted">Last study: {item.lastStatus}</span>}
                  <select
                    aria-label={`Status for ${item.title}`}
                    value={item.status}
                    onChange={(e) => {
                      const status = e.target.value;
                      change((latest) => editPriorAction(latest, item, { status }));
                    }}
                  >
                    {statusChoices(item).map(([value, name]) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <Button kind="subtle" onClick={() => change((latest) => removePriorAction(latest, item))}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="5. Team list">
        <SettingsExpander
          title="Planned workshop participants"
          about="The one list of the team, with its facilitator and scribe. Session attendance and the report cover use it."
          state={`${readiness.teamConfirmed}/${readiness.teamTotal} confirmed`}
        >
          <form
            className="prep-inline-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (!memberName.trim()) return;
              const added: StudyMember = {
                id: newId(),
                name: memberName.trim(),
                role: memberRole.trim(),
                discipline: memberDisc,
                company: memberCompany.trim(),
                confirmed: false,
              };
              editTeam((list) => [...list, added]);
              setMemberName('');
              setMemberRole('');
              setMemberCompany('');
            }}
          >
            <input
              type="text"
              aria-label="Team member name"
              placeholder="Name"
              value={memberName}
              onChange={(e) => setMemberName(e.target.value)}
            />
            <input
              type="text"
              aria-label="Team member role"
              placeholder="Role (e.g. Senior Operator)"
              value={memberRole}
              onChange={(e) => setMemberRole(e.target.value)}
            />
            <select
              aria-label="Team member discipline"
              value={memberDisc}
              onChange={(e) => setMemberDisc(e.target.value as AttendeeDiscipline)}
            >
              {ATTENDEE_DISCIPLINES.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label="Team member company"
              placeholder="Company / Unit"
              value={memberCompany}
              onChange={(e) => setMemberCompany(e.target.value)}
            />
            <Button kind="primary" type="submit" disabled={!memberName.trim()}>
              + Add member
            </Button>
          </form>

          {team.length > 0 && (
            <ul className="prep-card-list">
              {team.map((m) => (
                <li key={m.id} className="prep-card-row">
                  <label className="tick">
                    <input
                      type="checkbox"
                      aria-label={`Confirmed ${m.name}`}
                      checked={m.confirmed}
                      onChange={(e) => {
                        const confirmed = e.target.checked;
                        editTeam((list) => list.map((x) => (x.id === m.id ? { ...x, confirmed } : x)));
                      }}
                    />
                    <strong>{m.name}</strong>
                  </label>
                  <select
                    aria-label={`Discipline of ${m.name}`}
                    value={m.discipline}
                    onChange={(e) => {
                      const discipline = e.target.value as AttendeeDiscipline;
                      editTeam((list) => list.map((x) => (x.id === m.id ? { ...x, discipline } : x)));
                    }}
                  >
                    {ATTENDEE_DISCIPLINES.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <span className="prep-card-text">
                    {[m.role, m.company, m.qualifications].filter(Boolean).join(' · ') || 'Participant'}
                  </span>
                  <Button
                    kind="subtle"
                    aria-label={`Remove ${m.name} from the team list`}
                    onClick={() => editTeam((list) => list.filter((x) => x.id !== m.id))}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SettingsExpander>
      </SettingsGroup>

      <SettingsGroup title="6. Ready-to-meet checklist">
        <SettingsExpander
          title="Pre-PHA gate checklist"
          about="What should be in place before the team meets. Hazwright checks what it can from the study."
          state={`${readiness.readyDone}/${readiness.readyTotal} (${readiness.percent}%)`}
          open
        >
          <ul className="prep-ready-list">
            {readiness.ready.map((item) => {
              const mark = (done: boolean) => change((latest) => markReadyAction(latest, item.id, done));
              const words = <span className={item.ready ? 'prep-done-text' : undefined}>{item.label}</span>;
              return (
                <li key={item.id}>
                  {item.missing === null ? (
                    <label className="tick">
                      <input type="checkbox" aria-label={item.label} checked={item.ready !== null} onChange={(e) => mark(e.target.checked)} />
                      {words}
                    </label>
                  ) : (
                    <>
                      <span className="prep-ready-state" aria-hidden="true">
                        {item.ready ? '✓' : '○'}
                      </span>
                      {words}
                      {!item.ready && <span className="prep-ready-missing">{item.missing}</span>}
                    </>
                  )}
                  {item.ready === 'study' && <span className="prep-muted">Ready</span>}
                  {item.ready === 'hand' && (
                    <span className="prep-muted">Marked ready by hand{item.missing ? `. ${item.missing}` : ''}</span>
                  )}
                  {item.missing && (
                    <Button
                      aria-label={`${item.ready ? 'Take the mark off' : 'Mark ready anyway'}: ${item.label}`}
                      onClick={() => mark(!item.ready)}
                    >
                      {item.ready ? 'Take the mark off' : 'Mark ready anyway'}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </SettingsExpander>
      </SettingsGroup>
    </div>
  );
}

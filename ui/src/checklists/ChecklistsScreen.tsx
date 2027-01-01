import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { api } from '../study/api';
import {
  CHECKLIST_TEMPLATES, QUESTION_PRIORITIES, QUESTION_PRIORITY_LABELS, QUESTION_STATUSES, QUESTION_STATUS_LABELS,
  QUESTION_TYPES, QUESTION_TYPE_LABELS, allChecklistsSummary, checklistFilename, checklistStats, checklistsOf,
  createChecklistFromTemplate, exportChecklistTemplate, lastTimeText, newChecklistQuestion, parseChecklistTemplate,
  type ChecklistEdit, type ChecklistQuestion, type ChecklistQuestionPatch, type ChecklistTemplateId,
  type ChecklistsData, type CustomChecklist, type QuestionPriority, type QuestionStatus, type QuestionType,
} from './checklists';
import { newId } from '../study/columns';
import { buildIndex, type Entries, type Entry } from '../study/model';
import { BufferedInput, BufferedTextarea } from '../shared/BufferedInput';
import { Button, Dialog, Message } from '../shared/ui';
import './checklists.scss';

export type ChecklistsMode = 'answer' | 'builder';
export type StatusFilter = 'all' | QuestionStatus;
export type ChecklistsScreenProps = {
  entries: Entries; data?: ChecklistsData; onEdit: (edit: ChecklistEdit) => void;
  onPromoteToRecommendation?: (checklistId: string, question: ChecklistQuestion, nodeId?: string) => void;
  onJumpToNode?: (nodeId: string) => void; initialChecklistId?: string; initialMode?: ChecklistsMode;
  undo?: string | null; onUndo?: () => void;
};

const lbl = (e: Entry | undefined, fb: string) => e?.text.trim() || fb;
const F = ({ id, l, full, children }: { id: string; l: string; full?: boolean; children: ReactNode }) => <div className={`chk-field${full ? ' chk-field-full' : ''}`}><label htmlFor={id}>{l}</label>{children}</div>;
const Inp = ({ id, l, v, ph, rk, live, fn, onEnter }: { id: string; l: string; v: string; ph?: string; rk?: string; live?: boolean; fn: (v: string) => void; onEnter?: () => void }) => (
  <F id={id} l={l}>
    {live
      ? <input id={id} type="text" placeholder={ph} value={v} onChange={(e) => fn(e.target.value)} onKeyDown={onEnter ? (e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } } : undefined} />
      : <BufferedInput id={id} type="text" placeholder={ph} value={v} resetKey={rk} onCommit={fn} onKeyDown={onEnter ? (e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } } : undefined} />}
  </F>
);
const Ta = ({ id, l, v, ph, rows = 2, full, af, rk, live, fn }: { id: string; l: string; v: string; ph?: string; rows?: number; full?: boolean; af?: boolean; rk?: string; live?: boolean; fn: (v: string) => void }) => (
  <F id={id} l={l} full={full}>
    {live
      ? <textarea id={id} data-autofocus={af || undefined} rows={rows} placeholder={ph} value={v} onChange={(e) => fn(e.target.value)} />
      : <BufferedTextarea id={id} data-autofocus={af || undefined} rows={rows} placeholder={ph} value={v} resetKey={rk} onCommit={fn} />}
  </F>
);
const SEGS: Partial<Record<QuestionType, [string, readonly [string, string, string][]]>> = {
  'yes-no-na': ['Yes, No, or N/A', [['yes', 'Yes', 'is-positive'], ['no', 'No', 'is-negative'], ['na', 'N/A', '']]],
  'pass-fail': ['Pass, Fail, or N/A', [['pass', 'Pass', 'is-positive'], ['fail', 'Fail', 'is-negative'], ['na', 'N/A', '']]],
  rating: ['Rating 1 to 5', ['1', '2', '3', '4', '5'].map((v) => [v, v, Number(v) <= 2 ? 'is-negative' : 'is-positive'])],
};

export function ChecklistsScreen({ entries, data: dataProp, onEdit, onPromoteToRecommendation, onJumpToNode, initialChecklistId, initialMode = 'answer', undo, onUndo }: ChecklistsScreenProps) {
  const data = dataProp ?? checklistsOf(entries), index = useMemo(() => buildIndex(entries), [entries]), sum = useMemo(() => allChecklistsSummary(data), [data]);
  const [selId, setSelId] = useState(() => initialChecklistId ?? data.checklists[0]?.id ?? '');
  const [mode, setMode] = useState<ChecklistsMode>(initialMode);
  const [stF, setStF] = useState<StatusFilter>('all');
  const [secF, setSecF] = useState('all');
  const [qStr, setQStr] = useState('');
  const [menu, setMenu] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [prom, setProm] = useState<{ cid: string; q: ChecklistQuestion; text: string; nid: string } | null>(null);
  const [del, setDel] = useState<CustomChecklist | null>(null);
  const fileRef = useRef<HTMLInputElement>(null), menuRef = useRef<HTMLDivElement>(null);

  const active = useMemo(() => data.checklists.find((c) => c.id === selId) ?? data.checklists[0] ?? null, [data.checklists, selId]);
  const st = useMemo(() => (active ? checklistStats(active) : null), [active]);

  useEffect(() => {
    if (!menu) return;
    const onK = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
    const onD = (e: MouseEvent) => menuRef.current && !menuRef.current.contains(e.target as Node) && setMenu(false);
    window.addEventListener('keydown', onK); window.addEventListener('mousedown', onD);
    return () => { window.removeEventListener('keydown', onK); window.removeEventListener('mousedown', onD); };
  }, [menu]);

  const pick = (id: string) => { setSelId(id); setSecF('all'); setStF('all'); setQStr(''); };
  const addTpl = (id: ChecklistTemplateId) => {
    const c = createChecklistFromTemplate(id);
    onEdit({ change: 'addChecklist', checklist: c }); pick(c.id); setMenu(false);
    if (id === 'blank') setMode('builder');
    setMsg({ kind: 'info', text: `Added "${c.title}".` });
  };

  async function onExport(withAnswers: boolean) {
    if (!active) return;
    const json = exportChecklistTemplate(active, undefined, withAnswers), fn = checklistFilename(active.title);
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      try {
        const p = await api.pickExportFile(fn, 'Hazwright checklist', 'hazcheck');
        if (!p) return;
        await api.saveBytes(p, new TextEncoder().encode(json));
        setMsg({ kind: 'info', text: `Exported "${active.title}" ${withAnswers ? 'with its answers' : 'without answers'}.` });
      } catch (e) { setMsg({ kind: 'error', text: `Export failed: ${e instanceof Error ? e.message : String(e)}` }); }
      return;
    }
    const u = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: u, download: fn });
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(u);
    setMsg({ kind: 'info', text: `Exported "${active.title}" ${withAnswers ? 'with its answers' : 'without answers'}.` });
  }

  async function onImport(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try {
      const r = parseChecklistTemplate(await f.text());
      if (!r.ok) return setMsg({ kind: 'error', text: `Import failed: ${r.error}` });
      onEdit({ change: 'addChecklist', checklist: r.checklist }); pick(r.checklist.id);
      setMsg({ kind: 'info', text: `Imported "${r.checklist.title}" (${r.checklist.questions.length} questions).` });
    } catch { setMsg({ kind: 'error', text: 'Could not read the selected .hazcheck file.' }); }
  }

  const ql = qStr.trim().toLowerCase();
  const grouped = useMemo(() => {
    if (!active) return [];
    const order = [...active.sections], map = new Map<string, ChecklistQuestion[]>();
    for (const q of active.questions) {
      if ((stF !== 'all' && q.status !== stF) || (secF !== 'all' && q.section !== secF)) continue;
      if (ql && !`${q.prompt} ${q.section} ${q.evidence} ${q.notes} ${q.answer} ${lastTimeText(q) ?? ''}`.toLowerCase().includes(ql)) continue;
      if (!order.includes(q.section)) order.push(q.section);
      map.set(q.section, [...(map.get(q.section) ?? []), q]);
    }
    return order.filter((s) => map.has(s)).map((section) => ({ section, questions: map.get(section)! }));
  }, [active, stF, secF, ql]);

  return (
    <div className="chk-screen">
      <aside className="chk-sidebar" aria-label="Checklists">
        <div className="chk-sidebar-head">
          <h2>Checklists</h2>
          <span className={`chk-overall-pill${sum.gaps > 0 ? ' has-gaps' : ''}`}>{sum.percentComplete}%{sum.gaps > 0 ? ` · ${sum.gaps} gap${sum.gaps === 1 ? '' : 's'}` : ''}</span>
        </div>
        <div className="chk-list" role="listbox" aria-label="Study checklists">
          {!data.checklists.length ? <div className="chk-empty"><p>No checklists yet.</p><Button kind="primary" onClick={() => addTpl('human-factors')}>+ Add Human Factors</Button></div> : data.checklists.map((c) => {
            const cs = sum.byChecklist[c.id] ?? checklistStats(c);
            return (
              <button key={c.id} type="button" role="option" aria-selected={active?.id === c.id} className="chk-list-item" onClick={() => pick(c.id)}>
                <div className="chk-list-item-top"><span className="chk-list-item-title">{c.title}</span>{cs.gaps > 0 && <span className="chk-gap-badge" title={`${cs.gaps} open gap(s)`}>{cs.gaps}</span>}</div>
                {c.standard && <span className="chk-list-item-standard">{c.standard}</span>}
                <div className="chk-progress-track" aria-hidden="true"><div className={`chk-progress-fill${cs.percentComplete === 100 && cs.total > 0 ? ' is-complete' : ''}`} style={{ width: `${cs.percentComplete}%` }} /></div>
                <div className="chk-list-item-meta"><span>{cs.answered}/{cs.total} answered</span><span>{cs.percentComplete}%</span></div>
              </button>
            );
          })}
        </div>
        <div className="chk-sidebar-actions">
          <div className="chk-template-wrap" ref={menuRef}>
            <Button kind="primary" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}><span>+ New from template</span><span aria-hidden="true">▾</span></Button>
            {menu && (
              <div className="chk-template-menu" role="menu" aria-label="Checklist templates">
                {CHECKLIST_TEMPLATES.map((t) => <button key={t.id} type="button" role="menuitem" className="chk-template-option" onClick={() => addTpl(t.id)}><strong>{t.title}</strong><span>{t.standard ? `${t.standard} · ` : ''}{!t.questions.length ? 'Start from scratch' : `${t.questions.length} questions`}</span></button>)}
              </div>
            )}
          </div>
          <div className="chk-io-row">
            <Button className="chk-io-wide" onClick={() => fileRef.current?.click()}>Import .hazcheck</Button>
            <Button disabled={!active} onClick={() => void onExport(false)}>Export questions</Button>
            <Button disabled={!active} onClick={() => void onExport(true)}>Export with answers</Button>
            <input ref={fileRef} type="file" accept=".hazcheck,.json,application/json" className="chk-sr-only" onChange={onImport} />
          </div>
        </div>
      </aside>

      <main className="chk-main">
        {msg && <Message kind={msg.kind} text={msg.text} onClose={() => setMsg(null)} />}
        {!active || !st ? (
          <div className="chk-inner"><div className="chk-empty"><h2>No checklist selected</h2><p>Create a checklist from an OSHA / API / CCPS template or import a .hazcheck file.</p><Button kind="primary" onClick={() => addTpl('human-factors')}>+ New Human Factors Checklist</Button></div></div>
        ) : (
          <div className="chk-inner">
            <header className="chk-header">
              <div className="chk-header-text"><h1><span>{active.title}</span>{active.standard && <span className="chk-standard-tag">{active.standard}</span>}</h1>{active.description && <p>{active.description}</p>}</div>
              <div className="chk-header-controls">
                {undo && onUndo && <Button kind="subtle" onClick={onUndo} title={`Undo ${undo}`}>Undo</Button>}
                <div className="chk-mode-toggle" role="group" aria-label="Checklist mode">
                  <button type="button" aria-pressed={mode === 'answer'} onClick={() => setMode('answer')}>Answer / Review</button>
                  <button type="button" aria-pressed={mode === 'builder'} onClick={() => setMode('builder')}>Builder</button>
                </div>
              </div>
            </header>

            <section className="chk-stats-strip" aria-label="Checklist progress">
              {([['Completion', `${st.percentComplete}% (${st.answered}/${st.total})`, ''], ['Compliant', st.compliant, ' is-compliant'], ['Gaps', st.gaps, ' is-gap'], ['N/A', st.na, ''], ['Promoted', st.promoted, ' is-promoted']] as const).map(([l, v, cls]) => (
                <div key={l} className={`chk-stat-card${cls}`}><span className="chk-stat-label">{l}</span><span className="chk-stat-value">{v}</span></div>
              ))}
            </section>

            {mode === 'answer' ? (
              !active.questions.length ? (
                <div className="chk-empty"><h3>This checklist has no questions yet</h3><p>Switch to Builder mode to add sections and questions.</p><Button kind="primary" onClick={() => setMode('builder')}>Open Builder</Button></div>
              ) : (
                <>
                  <div className="chk-filters" role="region" aria-label="Filter questions">
                    <div className="chk-filter-chips" role="group" aria-label="Filter by status">
                      {([['all', `All (${st.total})`], ['unanswered', `Unanswered (${st.unanswered})`], ['gap', `Gaps (${st.gaps})`], ['compliant', `Compliant (${st.compliant})`], ['na', `N/A (${st.na})`]] as [StatusFilter, string][]).map(([k, l]) => <button key={k} type="button" className="chk-chip" aria-pressed={stF === k} onClick={() => setStF(k)}>{l}</button>)}
                    </div>
                    <span className="chk-filter-spacer" />
                    <select aria-label="Filter by section" value={secF} onChange={(e) => setSecF(e.target.value)}><option value="all">All sections</option>{active.sections.map((s) => <option key={s} value={s}>{s}</option>)}</select>
                    <input type="search" className="chk-filter-search" aria-label="Search questions" placeholder="Search questions or notes..." value={qStr} onChange={(e) => setQStr(e.target.value)} />
                  </div>
                  {!grouped.length ? <div className="chk-empty"><p>No questions match the current filters.</p><Button onClick={() => { setStF('all'); setSecF('all'); setQStr(''); }}>Clear filters</Button></div> : grouped.map(({ section, questions }) => {
                    const sec = st.bySection[section];
                    return (
                      <section key={section} className="chk-section-group">
                        <div className="chk-section-heading"><h3>{section}</h3>{sec && <span>{sec.answered}/{sec.total} answered{sec.gaps > 0 ? ` · ${sec.gaps} gap${sec.gaps === 1 ? '' : 's'}` : ''}</span>}</div>
                        {questions.map((q) => <AnswerCard key={q.id} cid={active.id} q={q} nodes={index.nodes} onEdit={onEdit} onJump={onJumpToNode} onPromote={() => setProm({ cid: active.id, q, text: q.recommendationText?.trim() || `Address checklist gap: ${q.prompt}`, nid: q.linkedNodeId ?? '' })} />)}
                      </section>
                    );
                  })}
                </>
              )
            ) : <BuilderView c={active} idx={data.checklists.findIndex((x) => x.id === active.id)} count={data.checklists.length} onEdit={onEdit} onSelect={setSelId} onDelete={() => setDel(active)} />}
          </div>
        )}
      </main>

      {prom && (
        <Dialog title="Promote to Recommendation" primaryText="Promote" secondaryText="Cancel" primaryDisabled={!prom.text.trim()}
          onPrimary={() => {
            const t = prom.text.trim();
            onEdit({ change: 'updateQuestion', checklistId: prom.cid, questionId: prom.q.id, patch: { recommendationText: t, linkedNodeId: prom.nid || null } });
            onPromoteToRecommendation?.(prom.cid, { ...prom.q, recommendationText: t, ...(prom.nid ? { linkedNodeId: prom.nid } : {}) }, prom.nid || undefined);
            setProm(null);
          }}
          onSecondary={() => setProm(null)} onClose={() => setProm(null)}
        >
          <div className="chk-dialog-form">
            <Ta id="chk-promote-text" l="Recommendation wording" rows={4} af live v={prom.text} fn={(text) => setProm((p) => (p ? { ...p, text } : null))} />
            {index.nodes.length > 0 && <F id="chk-promote-node" l="Link to study node (optional)"><select id="chk-promote-node" value={prom.nid} onChange={(e) => setProm((p) => (p ? { ...p, nid: e.target.value } : null))}><option value="">Study-level (no specific node)</option>{index.nodes.map((n) => <option key={n.id} value={n.id}>{lbl(n, 'Untitled node')}</option>)}</select></F>}
          </div>
        </Dialog>
      )}

      {del && (
        <Dialog title="Delete checklist" primaryText="Delete" secondaryText="Cancel" onPrimary={() => { onEdit({ change: 'removeChecklist', id: del.id }); setDel(null); }} onSecondary={() => setDel(null)} onClose={() => setDel(null)}>
          <p>Remove <strong>{del.title}</strong> and its {del.questions.length} question{del.questions.length === 1 ? '' : 's'}? You can undo this change.</p>
        </Dialog>
      )}
    </div>
  );
}

function AnswerCard({ cid, q, nodes, onEdit, onPromote, onJump }: { cid: string; q: ChecklistQuestion; nodes: Entry[]; onEdit: (e: ChecklistEdit) => void; onPromote: () => void; onJump?: (nid: string) => void }) {
  const ans = (answer: string) => onEdit({ change: 'answerQuestion', checklistId: cid, questionId: q.id, answer });
  const patch = (p: ChecklistQuestionPatch) => onEdit({ change: 'updateQuestion', checklistId: cid, questionId: q.id, patch: p });
  const seg = SEGS[q.type], last = lastTimeText(q);
  return (
    <article className={`chk-question-card status-${q.status}`}>
      <div className="chk-question-top">
        <p className="chk-question-prompt">{q.prompt || '(Untitled question)'}</p>
        <div className="chk-question-badges">
          {q.priority && <span className={`chk-priority-pill priority-${q.priority}`}>{QUESTION_PRIORITY_LABELS[q.priority]} priority</span>}
          <span className={`chk-status-pill status-${q.status}`}>{QUESTION_STATUS_LABELS[q.status]}</span>
          {q.promotedItemId && <span className="chk-promoted-pill">Promoted ✓</span>}
        </div>
      </div>
      {last !== null && <p className="chk-last-time"><strong>Last time</strong> <span>{last}</span></p>}
      <div className="chk-answer-row">
        {seg && <div className="chk-segmented" role="group" aria-label={seg[0]}>{seg[1].map(([v, l, t]) => <button key={v} type="button" className={t} aria-pressed={q.answer === v} onClick={() => ans(q.answer === v ? '' : v)}>{l}</button>)}</div>}
        {q.type === 'select' && <select aria-label="Select answer" value={q.answer} onChange={(e) => ans(e.target.value)}><option value="">Choose an option...</option>{(q.choices ?? []).map((ch) => <option key={ch} value={ch}>{ch}</option>)}</select>}
        {q.type === 'text' && <BufferedTextarea className="chk-answer-text" aria-label="Response" placeholder="Record assessment response..." rows={2} resetKey={q.id} value={q.answer} onCommit={ans} />}
        {(q.type === 'text' || q.type === 'select' || q.type === 'rating') && <select aria-label="Compliance status" value={q.status} onChange={(e) => patch({ status: e.target.value as QuestionStatus })}>{QUESTION_STATUSES.map((s) => <option key={s} value={s}>Status: {QUESTION_STATUS_LABELS[s]}</option>)}</select>}
      </div>
      <div className="chk-details-grid">
        <Inp id={`ev-${q.id}`} l="Evidence / Reference" ph="Drawing, procedure ID, field verification..." rk={q.id} v={q.evidence} fn={(evidence) => patch({ evidence })} />
        <Inp id={`notes-${q.id}`} l="Notes" ph="Team discussion or follow-up notes..." rk={q.id} v={q.notes} fn={(notes) => patch({ notes })} />
      </div>
      <div className="chk-card-footer">
        <div className="chk-footer-left">
          <select aria-label="Priority" value={q.priority} onChange={(e) => patch({ priority: e.target.value as QuestionPriority })}>{QUESTION_PRIORITIES.map((p) => <option key={p || 'none'} value={p}>Priority: {QUESTION_PRIORITY_LABELS[p]}</option>)}</select>
          {nodes.length > 0 && <select aria-label="Linked study node" value={q.linkedNodeId ?? ''} onChange={(e) => patch({ linkedNodeId: e.target.value || null })}><option value="">No linked node</option>{nodes.map((n) => <option key={n.id} value={n.id}>Node: {lbl(n, 'Untitled node')}</option>)}</select>}
          {q.linkedNodeId && onJump && <Button kind="subtle" onClick={() => onJump(q.linkedNodeId!)}>Jump to node →</Button>}
        </div>
        <Button kind={q.status === 'gap' && !q.promotedItemId ? 'primary' : 'secondary'} onClick={onPromote}>{q.promotedItemId ? 'Update / Re-promote' : 'Promote to Recommendation'}</Button>
      </div>
    </article>
  );
}

function BuilderView({ c, idx, count, onEdit, onSelect, onDelete }: { c: CustomChecklist; idx: number; count: number; onEdit: (e: ChecklistEdit) => void; onSelect: (id: string) => void; onDelete: () => void }) {
  const [newSec, setNewSec] = useState(''), [newPrompt, setNewPrompt] = useState('');
  const [secPick, setSecPick] = useState(c.sections[0] ?? 'General'), [typePick, setTypePick] = useState<QuestionType>('yes-no-na');
  useEffect(() => { if (!c.sections.includes(secPick)) setSecPick(c.sections[0] ?? 'General'); }, [c.sections, secPick]);

  const addSec = () => { if (newSec.trim()) { onEdit({ change: 'addSection', checklistId: c.id, name: newSec.trim() }); setNewSec(''); } };
  const addQ = () => { onEdit({ change: 'addQuestion', checklistId: c.id, question: newChecklistQuestion({ section: secPick || c.sections[0] || 'General', prompt: newPrompt.trim() || 'New checklist question', type: typePick }) }); setNewPrompt(''); };

  return (
    <>
      <section className="chk-card" aria-label="Checklist details">
        <h3>Checklist Details</h3>
        <div className="chk-builder-meta-grid">
          <Inp id="chk-title-input" l="Title" rk={c.id} v={c.title} fn={(title) => onEdit({ change: 'updateChecklist', id: c.id, patch: { title } })} />
          <Inp id="chk-standard-input" l="Standard / Reference" ph="e.g. OSHA 1910.119(e), API RP 752, CCPS" rk={c.id} v={c.standard} fn={(standard) => onEdit({ change: 'updateChecklist', id: c.id, patch: { standard } })} />
          <Ta id="chk-desc-input" l="Description" full ph="Scope and purpose of this checklist..." rk={c.id} v={c.description} fn={(description) => onEdit({ change: 'updateChecklist', id: c.id, patch: { description } })} />
        </div>
        <div className="chk-builder-actions">
          <Button onClick={() => { const copyId = newId(); onEdit({ change: 'duplicateChecklist', id: c.id, copyId }); onSelect(copyId); }}>Duplicate checklist</Button>
          <Button disabled={idx <= 0} onClick={() => onEdit({ change: 'reorderChecklist', id: c.id, toIndex: idx - 1 })}>Move up ↑</Button>
          <Button disabled={idx >= count - 1} onClick={() => onEdit({ change: 'reorderChecklist', id: c.id, toIndex: idx + 1 })}>Move down ↓</Button>
          <Button kind="danger" onClick={onDelete}>Delete checklist</Button>
        </div>
      </section>

      <section className="chk-card" aria-label="Sections">
        <h3>Sections ({c.sections.length})</h3>
        {c.sections.map((sec, sIdx) => <SecRow key={`${sIdx}-${sec}`} name={sec} n={c.questions.filter((q) => q.section === sec).length} i={sIdx} total={c.sections.length} cid={c.id} onEdit={onEdit} />)}
        <div className="chk-add-row">
          <input type="text" aria-label="New section name" placeholder="New section name..." value={newSec} onChange={(e) => setNewSec(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSec(); } }} />
          <Button disabled={!newSec.trim()} onClick={addSec}>+ Add section</Button>
        </div>
      </section>

      <section className="chk-card" aria-label="Questions">
        <h3>Questions ({c.questions.length})</h3>
        {c.questions.map((q, qi) => <QRow key={q.id} i={qi} total={c.questions.length} q={q} secs={c.sections} cid={c.id} onEdit={onEdit} />)}
        <div className="chk-builder-q">
          <div className="chk-builder-q-head"><span className="chk-builder-q-num">Add a new question</span></div>
          <Inp id="chk-new-q-prompt" l="Question prompt" ph="Write the review question..." live v={newPrompt} fn={setNewPrompt} onEnter={addQ} />
          <div className="chk-builder-q-row">
            <F id="chk-new-q-section" l="Section"><select id="chk-new-q-section" value={secPick} onChange={(e) => setSecPick(e.target.value)}>{c.sections.map((s) => <option key={s} value={s}>{s}</option>)}</select></F>
            <F id="chk-new-q-type" l="Answer type"><select id="chk-new-q-type" value={typePick} onChange={(e) => setTypePick(e.target.value as QuestionType)}>{QUESTION_TYPES.map((t) => <option key={t} value={t}>{QUESTION_TYPE_LABELS[t]}</option>)}</select></F>
            <div className="chk-field" style={{ justifyContent: 'flex-end' }}><Button kind="primary" onClick={addQ}>+ Add question</Button></div>
          </div>
        </div>
      </section>
    </>
  );
}

function SecRow({ name, n, i, total, cid, onEdit }: { name: string; n: number; i: number; total: number; cid: string; onEdit: (e: ChecklistEdit) => void }) {
  const [d, setD] = useState(name);
  useEffect(() => setD(name), [name]);
  const commit = () => { const t = d.trim(); if (t && t !== name) onEdit({ change: 'renameSection', checklistId: cid, oldName: name, newName: t }); else setD(name); };
  return (
    <div className="chk-section-row">
      <input type="text" aria-label={`Section name ${name}`} value={d} onChange={(e) => setD(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
      <span className="chk-section-count">{n} question{n === 1 ? '' : 's'}</span>
      <Button kind="subtle" disabled={i <= 0} onClick={() => onEdit({ change: 'reorderSection', checklistId: cid, name, toIndex: i - 1 })} title="Move section up">↑</Button>
      <Button kind="subtle" disabled={i >= total - 1} onClick={() => onEdit({ change: 'reorderSection', checklistId: cid, name, toIndex: i + 1 })} title="Move section down">↓</Button>
      <Button kind="danger" disabled={total <= 1} onClick={() => onEdit({ change: 'removeSection', checklistId: cid, name })} title="Remove section (questions move to the first remaining section)">Remove</Button>
    </div>
  );
}

function QRow({ i, total, q, secs, cid, onEdit }: { i: number; total: number; q: ChecklistQuestion; secs: string[]; cid: string; onEdit: (e: ChecklistEdit) => void }) {
  const patch = (p: ChecklistQuestionPatch) => onEdit({ change: 'updateQuestion', checklistId: cid, questionId: q.id, patch: p });
  return (
    <div className="chk-builder-q">
      <div className="chk-builder-q-head">
        <span className="chk-builder-q-num">Question #{i + 1}</span>
        <div className="chk-builder-actions">
          <Button kind="subtle" disabled={i <= 0} onClick={() => onEdit({ change: 'reorderQuestion', checklistId: cid, questionId: q.id, toIndex: i - 1 })} title="Move question up">↑</Button>
          <Button kind="subtle" disabled={i >= total - 1} onClick={() => onEdit({ change: 'reorderQuestion', checklistId: cid, questionId: q.id, toIndex: i + 1 })} title="Move question down">↓</Button>
          <Button kind="danger" onClick={() => onEdit({ change: 'removeQuestion', checklistId: cid, questionId: q.id })}>Delete</Button>
        </div>
      </div>
      <Ta id={`bq-prompt-${q.id}`} l="Prompt" rk={q.id} v={q.prompt} fn={(prompt) => patch({ prompt })} />
      <div className="chk-builder-q-row">
        <F id={`bq-sec-${q.id}`} l="Section"><select id={`bq-sec-${q.id}`} value={q.section} onChange={(e) => patch({ section: e.target.value })}>{secs.map((s) => <option key={s} value={s}>{s}</option>)}</select></F>
        <F id={`bq-type-${q.id}`} l="Answer type"><select id={`bq-type-${q.id}`} value={q.type} onChange={(e) => patch({ type: e.target.value as QuestionType })}>{QUESTION_TYPES.map((t) => <option key={t} value={t}>{QUESTION_TYPE_LABELS[t]}</option>)}</select></F>
        <F id={`bq-prio-${q.id}`} l="Default priority"><select id={`bq-prio-${q.id}`} value={q.priority} onChange={(e) => patch({ priority: e.target.value as QuestionPriority })}>{QUESTION_PRIORITIES.map((p) => <option key={p || 'none'} value={p}>{QUESTION_PRIORITY_LABELS[p]}</option>)}</select></F>
      </div>
      {q.type === 'select' && <Ta id={`bq-choices-${q.id}`} l="Pick list choices (one per line)" rows={3} ph={'Option 1\nOption 2\nOption 3'} rk={q.id} v={(q.choices ?? []).join('\n')} fn={(v) => patch({ choices: v.split('\n').map((l) => l.trim()).filter(Boolean) })} />}
    </div>
  );
}

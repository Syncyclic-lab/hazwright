// Dedicated Checklists Section & Customizable Checklist Builder UI.
// Two-pane layout: checklist sidebar with progress/gaps + Answer/Review vs Builder mode.
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { api } from './api';
import {
  CHECKLIST_TEMPLATES,
  QUESTION_PRIORITIES,
  QUESTION_PRIORITY_LABELS,
  QUESTION_STATUSES,
  QUESTION_STATUS_LABELS,
  QUESTION_TYPES,
  QUESTION_TYPE_LABELS,
  allChecklistsSummary,
  checklistFilename,
  checklistStats,
  checklistsOf,
  createChecklistFromTemplate,
  exportChecklistTemplate,
  newChecklistQuestion,
  parseChecklistTemplate,
  type ChecklistEdit,
  type ChecklistQuestion,
  type ChecklistQuestionPatch,
  type ChecklistTemplateId,
  type ChecklistsData,
  type CustomChecklist,
  type QuestionPriority,
  type QuestionStatus,
  type QuestionType,
} from './checklists';
import { newId } from './columns';
import { buildIndex, type Entries, type Entry } from './model';
import { Button, Dialog, Message } from './ui';
import './checklists.scss';

export type ChecklistsMode = 'answer' | 'builder';
export type StatusFilter = 'all' | QuestionStatus;

export type ChecklistsScreenProps = {
  entries: Entries;
  /** Optional override when state is held outside `entries` (defaults to `checklistsOf(entries)`). */
  data?: ChecklistsData;
  /** Applies a checklist edit (in Wave 2: `(edit) => send({ do: 'checklists', edit })`). */
  onEdit: (edit: ChecklistEdit) => void;
  /** Promote a checklist question/gap into a HAZOP recommendation (optionally linked to a node). */
  onPromoteToRecommendation?: (checklistId: string, question: ChecklistQuestion, nodeId?: string) => void;
  /** Optional callback to jump to a linked node in the HAZOP worksheet. */
  onJumpToNode?: (nodeId: string) => void;
  initialChecklistId?: string;
  initialMode?: ChecklistsMode;
  undo?: string | null;
  onUndo?: () => void;
};

function labelOf(entry: Entry | undefined, fallback: string): string {
  return entry?.text.trim() || fallback;
}

export function ChecklistsScreen({
  entries,
  data: dataProp,
  onEdit,
  onPromoteToRecommendation,
  onJumpToNode,
  initialChecklistId,
  initialMode = 'answer',
  undo,
  onUndo,
}: ChecklistsScreenProps) {
  const data = dataProp ?? checklistsOf(entries);
  const index = useMemo(() => buildIndex(entries), [entries]);
  const summary = useMemo(() => allChecklistsSummary(data), [data]);

  const [selectedId, setSelectedId] = useState<string>(
    () => initialChecklistId ?? data.checklists[0]?.id ?? '',
  );
  const [mode, setMode] = useState<ChecklistsMode>(initialMode);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sectionFilter, setSectionFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Dialog states
  const [promoteTarget, setPromoteTarget] = useState<{
    checklistId: string;
    question: ChecklistQuestion;
    recText: string;
    nodeId: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomChecklist | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const templateMenuRef = useRef<HTMLDivElement>(null);

  // Keep selectedId valid when checklists are added/removed
  const activeChecklist = useMemo(() => {
    const found = data.checklists.find((c) => c.id === selectedId);
    return found ?? data.checklists[0] ?? null;
  }, [data.checklists, selectedId]);

  const activeStats = useMemo(
    () => (activeChecklist ? checklistStats(activeChecklist) : null),
    [activeChecklist],
  );

  // Close template menu on outside click or Escape
  useEffect(() => {
    if (!templateMenuOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setTemplateMenuOpen(false);
    }
    function onClick(e: MouseEvent) {
      if (templateMenuRef.current && !templateMenuRef.current.contains(e.target as Node)) {
        setTemplateMenuOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [templateMenuOpen]);

  function handleSelectChecklist(id: string) {
    setSelectedId(id);
    setSectionFilter('all');
    setStatusFilter('all');
    setSearch('');
  }

  function handleAddFromTemplate(templateId: ChecklistTemplateId) {
    const created = createChecklistFromTemplate(templateId);
    onEdit({ change: 'addChecklist', checklist: created });
    setSelectedId(created.id);
    setTemplateMenuOpen(false);
    setSectionFilter('all');
    setStatusFilter('all');
    if (templateId === 'blank') setMode('builder');
    setNotice({ kind: 'info', text: `Added "${created.title}".` });
  }

  async function handleExportHazcheck() {
    if (!activeChecklist) return;
    const json = exportChecklistTemplate(activeChecklist);
    const filename = checklistFilename(activeChecklist.title);
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri) {
      try {
        const path = await api.pickExportFile(filename, 'Hazwright checklist', 'hazcheck');
        if (!path) return;
        await api.saveBytes(path, new TextEncoder().encode(json));
        setNotice({ kind: 'info', text: `Exported "${activeChecklist.title}" as .hazcheck template.` });
      } catch (err) {
        setNotice({ kind: 'error', text: `Export failed: ${err instanceof Error ? err.message : String(err)}` });
      }
      return;
    }
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setNotice({ kind: 'info', text: `Exported "${activeChecklist.title}" as .hazcheck template.` });
  }

  async function handleImportHazcheck(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = parseChecklistTemplate(text);
      if (!result.ok) {
        setNotice({ kind: 'error', text: `Import failed: ${result.error}` });
        return;
      }
      onEdit({ change: 'addChecklist', checklist: result.checklist });
      setSelectedId(result.checklist.id);
      setSectionFilter('all');
      setStatusFilter('all');
      setNotice({
        kind: 'info',
        text: `Imported "${result.checklist.title}" (${result.checklist.questions.length} questions).`,
      });
    } catch {
      setNotice({ kind: 'error', text: 'Could not read the selected .hazcheck file.' });
    }
  }

  function openPromoteDialog(checklistId: string, question: ChecklistQuestion) {
    const defaultRec =
      question.recommendationText?.trim() ||
      `Address checklist gap: ${question.prompt}`;
    setPromoteTarget({
      checklistId,
      question,
      recText: defaultRec,
      nodeId: question.linkedNodeId ?? '',
    });
  }

  function confirmPromote() {
    if (!promoteTarget) return;
    const { checklistId, question, recText, nodeId } = promoteTarget;
    const trimmedRec = recText.trim();
    const updatedQuestion: ChecklistQuestion = {
      ...question,
      recommendationText: trimmedRec,
      ...(nodeId ? { linkedNodeId: nodeId } : {}),
    };
    onEdit({
      change: 'updateQuestion',
      checklistId,
      questionId: question.id,
      patch: {
        recommendationText: trimmedRec,
        linkedNodeId: nodeId || null,
      },
    });
    onPromoteToRecommendation?.(checklistId, updatedQuestion, nodeId || undefined);
    setPromoteTarget(null);
  }

  return (
    <div className="chk-screen">
      {/* Left sidebar */}
      <aside className="chk-sidebar" aria-label="Checklists">
        <div className="chk-sidebar-head">
          <h2>Checklists</h2>
          <span className={`chk-overall-pill${summary.gaps > 0 ? ' has-gaps' : ''}`}>
            {summary.percentComplete}%{summary.gaps > 0 ? ` · ${summary.gaps} gap${summary.gaps === 1 ? '' : 's'}` : ''}
          </span>
        </div>

        <div className="chk-list" role="listbox" aria-label="Study checklists">
          {data.checklists.length === 0 ? (
            <div className="chk-empty">
              <p>No checklists yet.</p>
              <Button kind="primary" onClick={() => handleAddFromTemplate('human-factors')}>
                + Add Human Factors
              </Button>
            </div>
          ) : (
            data.checklists.map((c) => {
              const st = summary.byChecklist[c.id] ?? checklistStats(c);
              const selected = activeChecklist?.id === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className="chk-list-item"
                  onClick={() => handleSelectChecklist(c.id)}
                >
                  <div className="chk-list-item-top">
                    <span className="chk-list-item-title">{c.title}</span>
                    {st.gaps > 0 && (
                      <span className="chk-gap-badge" title={`${st.gaps} open gap(s)`}>
                        {st.gaps}
                      </span>
                    )}
                  </div>
                  {c.standard && <span className="chk-list-item-standard">{c.standard}</span>}
                  <div className="chk-progress-track" aria-hidden="true">
                    <div
                      className={`chk-progress-fill${st.percentComplete === 100 && st.total > 0 ? ' is-complete' : ''}`}
                      style={{ width: `${st.percentComplete}%` }}
                    />
                  </div>
                  <div className="chk-list-item-meta">
                    <span>
                      {st.answered}/{st.total} answered
                    </span>
                    <span>{st.percentComplete}%</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="chk-sidebar-actions">
          <div className="chk-template-wrap" ref={templateMenuRef}>
            <Button
              kind="primary"
              aria-haspopup="menu"
              aria-expanded={templateMenuOpen}
              onClick={() => setTemplateMenuOpen((v) => !v)}
            >
              <span>+ New from template</span>
              <span aria-hidden="true">▾</span>
            </Button>
            {templateMenuOpen && (
              <div className="chk-template-menu" role="menu" aria-label="Checklist templates">
                {CHECKLIST_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    role="menuitem"
                    className="chk-template-option"
                    onClick={() => handleAddFromTemplate(tpl.id)}
                  >
                    <strong>{tpl.title}</strong>
                    <span>
                      {tpl.standard ? `${tpl.standard} · ` : ''}
                      {tpl.questions.length === 0
                        ? 'Start from scratch'
                        : `${tpl.questions.length} questions`}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="chk-io-row">
            <Button onClick={() => fileInputRef.current?.click()}>Import .hazcheck</Button>
            <Button disabled={!activeChecklist} onClick={handleExportHazcheck}>
              Export .hazcheck
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".hazcheck,.json,application/json"
              className="chk-sr-only"
              onChange={handleImportHazcheck}
            />
          </div>
        </div>
      </aside>

      {/* Main area */}
      <main className="chk-main">
        {notice && (
          <Message kind={notice.kind} text={notice.text} onClose={() => setNotice(null)} />
        )}

        {!activeChecklist || !activeStats ? (
          <div className="chk-inner">
            <div className="chk-empty">
              <h2>No checklist selected</h2>
              <p>Create a checklist from an OSHA / API / CCPS template or import a .hazcheck file.</p>
              <Button kind="primary" onClick={() => handleAddFromTemplate('human-factors')}>
                + New Human Factors Checklist
              </Button>
            </div>
          </div>
        ) : (
          <div className="chk-inner">
            <header className="chk-header">
              <div className="chk-header-text">
                <h1>
                  <span>{activeChecklist.title}</span>
                  {activeChecklist.standard && (
                    <span className="chk-standard-tag">{activeChecklist.standard}</span>
                  )}
                </h1>
                {activeChecklist.description && <p>{activeChecklist.description}</p>}
              </div>

              <div className="chk-header-controls">
                {undo && onUndo && (
                  <Button kind="subtle" onClick={onUndo} title={`Undo ${undo}`}>
                    Undo
                  </Button>
                )}
                <div className="chk-mode-toggle" role="group" aria-label="Checklist mode">
                  <button
                    type="button"
                    aria-pressed={mode === 'answer'}
                    onClick={() => setMode('answer')}
                  >
                    Answer / Review
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === 'builder'}
                    onClick={() => setMode('builder')}
                  >
                    Builder
                  </button>
                </div>
              </div>
            </header>

            <section className="chk-stats-strip" aria-label="Checklist progress">
              <div className="chk-stat-card">
                <span className="chk-stat-label">Completion</span>
                <span className="chk-stat-value">
                  {activeStats.percentComplete}% ({activeStats.answered}/{activeStats.total})
                </span>
              </div>
              <div className="chk-stat-card is-compliant">
                <span className="chk-stat-label">Compliant</span>
                <span className="chk-stat-value">{activeStats.compliant}</span>
              </div>
              <div className="chk-stat-card is-gap">
                <span className="chk-stat-label">Gaps</span>
                <span className="chk-stat-value">{activeStats.gaps}</span>
              </div>
              <div className="chk-stat-card">
                <span className="chk-stat-label">N/A</span>
                <span className="chk-stat-value">{activeStats.na}</span>
              </div>
              <div className="chk-stat-card is-promoted">
                <span className="chk-stat-label">Promoted</span>
                <span className="chk-stat-value">{activeStats.promoted}</span>
              </div>
            </section>

            {mode === 'answer' ? (
              <AnswerModeView
                checklist={activeChecklist}
                stats={activeStats}
                nodes={index.nodes}
                statusFilter={statusFilter}
                onStatusFilter={setStatusFilter}
                sectionFilter={sectionFilter}
                onSectionFilter={setSectionFilter}
                search={search}
                onSearch={setSearch}
                onEdit={onEdit}
                onPromote={openPromoteDialog}
                onJumpToNode={onJumpToNode}
                onSwitchToBuilder={() => setMode('builder')}
              />
            ) : (
              <BuilderModeView
                checklist={activeChecklist}
                checklistIndex={data.checklists.findIndex((c) => c.id === activeChecklist.id)}
                checklistCount={data.checklists.length}
                onEdit={onEdit}
                onSelectChecklist={setSelectedId}
                onRequestDelete={() => setDeleteTarget(activeChecklist)}
              />
            )}
          </div>
        )}
      </main>

      {/* Promote to Recommendation dialog */}
      {promoteTarget && (
        <Dialog
          title="Promote to Recommendation"
          primaryText="Promote"
          secondaryText="Cancel"
          primaryDisabled={!promoteTarget.recText.trim()}
          onPrimary={confirmPromote}
          onSecondary={() => setPromoteTarget(null)}
          onClose={() => setPromoteTarget(null)}
        >
          <div className="chk-dialog-form">
            <div className="chk-field">
              <label htmlFor="chk-promote-text">Recommendation wording</label>
              <textarea
                id="chk-promote-text"
                data-autofocus
                rows={4}
                value={promoteTarget.recText}
                onChange={(e) =>
                  setPromoteTarget((prev) => (prev ? { ...prev, recText: e.target.value } : null))
                }
              />
            </div>

            {index.nodes.length > 0 && (
              <div className="chk-field">
                <label htmlFor="chk-promote-node">Link to study node (optional)</label>
                <select
                  id="chk-promote-node"
                  value={promoteTarget.nodeId}
                  onChange={(e) =>
                    setPromoteTarget((prev) => (prev ? { ...prev, nodeId: e.target.value } : null))
                  }
                >
                  <option value="">Study-level (no specific node)</option>
                  {index.nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {labelOf(node, 'Untitled node')}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </Dialog>
      )}

      {/* Delete Checklist confirmation dialog */}
      {deleteTarget && (
        <Dialog
          title="Delete checklist"
          primaryText="Delete"
          secondaryText="Cancel"
          onPrimary={() => {
            onEdit({ change: 'removeChecklist', id: deleteTarget.id });
            setDeleteTarget(null);
          }}
          onSecondary={() => setDeleteTarget(null)}
          onClose={() => setDeleteTarget(null)}
        >
          <p>
            Remove <strong>{deleteTarget.title}</strong> and its {deleteTarget.questions.length}{' '}
            question{deleteTarget.questions.length === 1 ? '' : 's'}? You can undo this change.
          </p>
        </Dialog>
      )}
    </div>
  );
}

// ---- Answer / Review Mode ----

type AnswerModeProps = {
  checklist: CustomChecklist;
  stats: ReturnType<typeof checklistStats>;
  nodes: Entry[];
  statusFilter: StatusFilter;
  onStatusFilter: (f: StatusFilter) => void;
  sectionFilter: string;
  onSectionFilter: (s: string) => void;
  search: string;
  onSearch: (q: string) => void;
  onEdit: (edit: ChecklistEdit) => void;
  onPromote: (checklistId: string, question: ChecklistQuestion) => void;
  onJumpToNode?: (nodeId: string) => void;
  onSwitchToBuilder: () => void;
};

function AnswerModeView({
  checklist,
  stats,
  nodes,
  statusFilter,
  onStatusFilter,
  sectionFilter,
  onSectionFilter,
  search,
  onSearch,
  onEdit,
  onPromote,
  onJumpToNode,
  onSwitchToBuilder,
}: AnswerModeProps) {
  const query = search.trim().toLowerCase();

  const filteredQuestions = useMemo(() => {
    return checklist.questions.filter((q) => {
      if (statusFilter !== 'all' && q.status !== statusFilter) return false;
      if (sectionFilter !== 'all' && q.section !== sectionFilter) return false;
      if (query) {
        const hay = `${q.prompt} ${q.section} ${q.evidence} ${q.notes} ${q.answer}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [checklist.questions, statusFilter, sectionFilter, query]);

  const grouped = useMemo(() => {
    const order = [...checklist.sections];
    const map = new Map<string, ChecklistQuestion[]>();
    for (const q of filteredQuestions) {
      if (!order.includes(q.section)) order.push(q.section);
      const list = map.get(q.section);
      if (list) list.push(q);
      else map.set(q.section, [q]);
    }
    return order
      .filter((sec) => map.has(sec))
      .map((sec) => ({ section: sec, questions: map.get(sec)! }));
  }, [checklist.sections, filteredQuestions]);

  if (checklist.questions.length === 0) {
    return (
      <div className="chk-empty">
        <h3>This checklist has no questions yet</h3>
        <p>Switch to Builder mode to add sections and questions.</p>
        <Button kind="primary" onClick={onSwitchToBuilder}>
          Open Builder
        </Button>
      </div>
    );
  }

  return (
    <>
      <div className="chk-filters" role="region" aria-label="Filter questions">
        <div className="chk-filter-chips" role="group" aria-label="Filter by status">
          {(
            [
              ['all', `All (${stats.total})`],
              ['unanswered', `Unanswered (${stats.unanswered})`],
              ['gap', `Gaps (${stats.gaps})`],
              ['compliant', `Compliant (${stats.compliant})`],
              ['na', `N/A (${stats.na})`],
            ] as [StatusFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="chk-chip"
              aria-pressed={statusFilter === key}
              onClick={() => onStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <span className="chk-filter-spacer" />

        <select
          aria-label="Filter by section"
          value={sectionFilter}
          onChange={(e) => onSectionFilter(e.target.value)}
        >
          <option value="all">All sections</option>
          {checklist.sections.map((sec) => (
            <option key={sec} value={sec}>
              {sec}
            </option>
          ))}
        </select>

        <input
          type="search"
          className="chk-filter-search"
          aria-label="Search questions"
          placeholder="Search questions or notes..."
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
      </div>

      {grouped.length === 0 ? (
        <div className="chk-empty">
          <p>No questions match the current filters.</p>
          <Button
            onClick={() => {
              onStatusFilter('all');
              onSectionFilter('all');
              onSearch('');
            }}
          >
            Clear filters
          </Button>
        </div>
      ) : (
        grouped.map(({ section, questions }) => {
          const secStats = stats.bySection[section];
          return (
            <section key={section} className="chk-section-group">
              <div className="chk-section-heading">
                <h3>{section}</h3>
                {secStats && (
                  <span>
                    {secStats.answered}/{secStats.total} answered
                    {secStats.gaps > 0 ? ` · ${secStats.gaps} gap${secStats.gaps === 1 ? '' : 's'}` : ''}
                  </span>
                )}
              </div>

              {questions.map((q) => (
                <QuestionAnswerCard
                  key={q.id}
                  checklistId={checklist.id}
                  question={q}
                  nodes={nodes}
                  onEdit={onEdit}
                  onPromote={onPromote}
                  onJumpToNode={onJumpToNode}
                />
              ))}
            </section>
          );
        })
      )}
    </>
  );
}

type QuestionAnswerCardProps = {
  checklistId: string;
  question: ChecklistQuestion;
  nodes: Entry[];
  onEdit: (edit: ChecklistEdit) => void;
  onPromote: (checklistId: string, question: ChecklistQuestion) => void;
  onJumpToNode?: (nodeId: string) => void;
};

function QuestionAnswerCard({
  checklistId,
  question,
  nodes,
  onEdit,
  onPromote,
  onJumpToNode,
}: QuestionAnswerCardProps) {
  function answer(val: string, status?: QuestionStatus) {
    onEdit({
      change: 'answerQuestion',
      checklistId,
      questionId: question.id,
      answer: val,
      ...(status !== undefined ? { status } : {}),
    });
  }

  function patch(p: ChecklistQuestionPatch) {
    onEdit({
      change: 'updateQuestion',
      checklistId,
      questionId: question.id,
      patch: p,
    });
  }

  return (
    <article className={`chk-question-card status-${question.status}`}>
      <div className="chk-question-top">
        <p className="chk-question-prompt">{question.prompt || '(Untitled question)'}</p>
        <div className="chk-question-badges">
          {question.priority && (
            <span className={`chk-priority-pill priority-${question.priority}`}>
              {QUESTION_PRIORITY_LABELS[question.priority]} priority
            </span>
          )}
          <span className={`chk-status-pill status-${question.status}`}>
            {QUESTION_STATUS_LABELS[question.status]}
          </span>
          {question.promotedItemId && <span className="chk-promoted-pill">Promoted ✓</span>}
        </div>
      </div>

      <div className="chk-answer-row">
        {question.type === 'yes-no-na' && (
          <div className="chk-segmented" role="group" aria-label="Yes, No, or N/A">
            {(
              [
                ['yes', 'Yes', 'is-positive'],
                ['no', 'No', 'is-negative'],
                ['na', 'N/A', ''],
              ] as const
            ).map(([val, label, tone]) => (
              <button
                key={val}
                type="button"
                className={tone}
                aria-pressed={question.answer === val}
                onClick={() => answer(question.answer === val ? '' : val)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {question.type === 'pass-fail' && (
          <div className="chk-segmented" role="group" aria-label="Pass, Fail, or N/A">
            {(
              [
                ['pass', 'Pass', 'is-positive'],
                ['fail', 'Fail', 'is-negative'],
                ['na', 'N/A', ''],
              ] as const
            ).map(([val, label, tone]) => (
              <button
                key={val}
                type="button"
                className={tone}
                aria-pressed={question.answer === val}
                onClick={() => answer(question.answer === val ? '' : val)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {question.type === 'rating' && (
          <div className="chk-segmented" role="group" aria-label="Rating 1 to 5">
            {['1', '2', '3', '4', '5'].map((val) => (
              <button
                key={val}
                type="button"
                className={Number(val) <= 2 ? 'is-negative' : 'is-positive'}
                aria-pressed={question.answer === val}
                onClick={() => answer(question.answer === val ? '' : val)}
              >
                {val}
              </button>
            ))}
          </div>
        )}

        {question.type === 'select' && (
          <select
            aria-label="Select answer"
            value={question.answer}
            onChange={(e) => answer(e.target.value)}
          >
            <option value="">Choose an option...</option>
            {(question.choices ?? []).map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </select>
        )}

        {question.type === 'text' && (
          <textarea
            className="chk-answer-text"
            aria-label="Response"
            placeholder="Record assessment response..."
            rows={2}
            value={question.answer}
            onChange={(e) => answer(e.target.value)}
          />
        )}

        {(question.type === 'text' || question.type === 'select' || question.type === 'rating') && (
          <select
            aria-label="Compliance status"
            value={question.status}
            onChange={(e) =>
              patch({ status: e.target.value as QuestionStatus })
            }
          >
            {QUESTION_STATUSES.map((st) => (
              <option key={st} value={st}>
                Status: {QUESTION_STATUS_LABELS[st]}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="chk-details-grid">
        <div className="chk-field">
          <label htmlFor={`ev-${question.id}`}>Evidence / Reference</label>
          <input
            id={`ev-${question.id}`}
            type="text"
            placeholder="Drawing, procedure ID, field verification..."
            value={question.evidence}
            onChange={(e) => patch({ evidence: e.target.value })}
          />
        </div>

        <div className="chk-field">
          <label htmlFor={`notes-${question.id}`}>Notes</label>
          <input
            id={`notes-${question.id}`}
            type="text"
            placeholder="Team discussion or follow-up notes..."
            value={question.notes}
            onChange={(e) => patch({ notes: e.target.value })}
          />
        </div>
      </div>

      <div className="chk-card-footer">
        <div className="chk-footer-left">
          <select
            aria-label="Priority"
            value={question.priority}
            onChange={(e) => patch({ priority: e.target.value as QuestionPriority })}
          >
            {QUESTION_PRIORITIES.map((p) => (
              <option key={p || 'none'} value={p}>
                Priority: {QUESTION_PRIORITY_LABELS[p]}
              </option>
            ))}
          </select>

          {nodes.length > 0 && (
            <select
              aria-label="Linked study node"
              value={question.linkedNodeId ?? ''}
              onChange={(e) => patch({ linkedNodeId: e.target.value || null })}
            >
              <option value="">No linked node</option>
              {nodes.map((node) => (
                <option key={node.id} value={node.id}>
                  Node: {labelOf(node, 'Untitled node')}
                </option>
              ))}
            </select>
          )}

          {question.linkedNodeId && onJumpToNode && (
            <Button kind="subtle" onClick={() => onJumpToNode(question.linkedNodeId!)}>
              Jump to node →
            </Button>
          )}
        </div>

        <Button
          kind={question.status === 'gap' && !question.promotedItemId ? 'primary' : 'secondary'}
          onClick={() => onPromote(checklistId, question)}
        >
          {question.promotedItemId ? 'Update / Re-promote' : 'Promote to Recommendation'}
        </Button>
      </div>
    </article>
  );
}

// ---- Builder Mode ----

type BuilderModeProps = {
  checklist: CustomChecklist;
  checklistIndex: number;
  checklistCount: number;
  onEdit: (edit: ChecklistEdit) => void;
  onSelectChecklist: (id: string) => void;
  onRequestDelete: () => void;
};

function BuilderModeView({
  checklist,
  checklistIndex,
  checklistCount,
  onEdit,
  onSelectChecklist,
  onRequestDelete,
}: BuilderModeProps) {
  const [newSectionName, setNewSectionName] = useState('');
  const [newQuestionPrompt, setNewQuestionPrompt] = useState('');
  const [newQuestionSection, setNewQuestionSection] = useState(checklist.sections[0] ?? 'General');
  const [newQuestionType, setNewQuestionType] = useState<QuestionType>('yes-no-na');

  // Keep newQuestionSection valid when sections change
  useEffect(() => {
    if (!checklist.sections.includes(newQuestionSection)) {
      setNewQuestionSection(checklist.sections[0] ?? 'General');
    }
  }, [checklist.sections, newQuestionSection]);

  function handleAddSection() {
    const trimmed = newSectionName.trim();
    if (!trimmed) return;
    onEdit({ change: 'addSection', checklistId: checklist.id, name: trimmed });
    setNewSectionName('');
  }

  function handleAddQuestion() {
    const prompt = newQuestionPrompt.trim() || 'New checklist question';
    const q = newChecklistQuestion({
      section: newQuestionSection || checklist.sections[0] || 'General',
      prompt,
      type: newQuestionType,
    });
    onEdit({ change: 'addQuestion', checklistId: checklist.id, question: q });
    setNewQuestionPrompt('');
  }

  function handleDuplicate() {
    const copyId = newId();
    onEdit({ change: 'duplicateChecklist', id: checklist.id, copyId });
    onSelectChecklist(copyId);
  }

  return (
    <>
      {/* Checklist details */}
      <section className="chk-card" aria-label="Checklist details">
        <h3>Checklist Details</h3>
        <div className="chk-builder-meta-grid">
          <div className="chk-field">
            <label htmlFor="chk-title-input">Title</label>
            <input
              id="chk-title-input"
              type="text"
              value={checklist.title}
              onChange={(e) =>
                onEdit({ change: 'updateChecklist', id: checklist.id, patch: { title: e.target.value } })
              }
            />
          </div>

          <div className="chk-field">
            <label htmlFor="chk-standard-input">Standard / Reference</label>
            <input
              id="chk-standard-input"
              type="text"
              placeholder="e.g. OSHA 1910.119(e), API RP 752, CCPS"
              value={checklist.standard}
              onChange={(e) =>
                onEdit({ change: 'updateChecklist', id: checklist.id, patch: { standard: e.target.value } })
              }
            />
          </div>

          <div className="chk-field chk-field-full">
            <label htmlFor="chk-desc-input">Description</label>
            <textarea
              id="chk-desc-input"
              rows={2}
              placeholder="Scope and purpose of this checklist..."
              value={checklist.description}
              onChange={(e) =>
                onEdit({
                  change: 'updateChecklist',
                  id: checklist.id,
                  patch: { description: e.target.value },
                })
              }
            />
          </div>
        </div>

        <div className="chk-builder-actions">
          <Button onClick={handleDuplicate}>Duplicate checklist</Button>
          <Button
            disabled={checklistIndex <= 0}
            onClick={() =>
              onEdit({ change: 'reorderChecklist', id: checklist.id, toIndex: checklistIndex - 1 })
            }
          >
            Move up ↑
          </Button>
          <Button
            disabled={checklistIndex >= checklistCount - 1}
            onClick={() =>
              onEdit({ change: 'reorderChecklist', id: checklist.id, toIndex: checklistIndex + 1 })
            }
          >
            Move down ↓
          </Button>
          <Button kind="danger" onClick={onRequestDelete}>
            Delete checklist
          </Button>
        </div>
      </section>

      {/* Sections manager */}
      <section className="chk-card" aria-label="Sections">
        <h3>Sections ({checklist.sections.length})</h3>
        {checklist.sections.map((sec, idx) => {
          const count = checklist.questions.filter((q) => q.section === sec).length;
          return (
            <SectionRow
              key={`${idx}-${sec}`}
              name={sec}
              count={count}
              canMoveUp={idx > 0}
              canMoveDown={idx < checklist.sections.length - 1}
              canRemove={checklist.sections.length > 1}
              onRename={(newName) =>
                onEdit({
                  change: 'renameSection',
                  checklistId: checklist.id,
                  oldName: sec,
                  newName,
                })
              }
              onMoveUp={() =>
                onEdit({
                  change: 'reorderSection',
                  checklistId: checklist.id,
                  name: sec,
                  toIndex: idx - 1,
                })
              }
              onMoveDown={() =>
                onEdit({
                  change: 'reorderSection',
                  checklistId: checklist.id,
                  name: sec,
                  toIndex: idx + 1,
                })
              }
              onRemove={() =>
                onEdit({
                  change: 'removeSection',
                  checklistId: checklist.id,
                  name: sec,
                })
              }
            />
          );
        })}

        <div className="chk-add-row">
          <input
            type="text"
            aria-label="New section name"
            placeholder="New section name..."
            value={newSectionName}
            onChange={(e) => setNewSectionName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddSection();
              }
            }}
          />
          <Button disabled={!newSectionName.trim()} onClick={handleAddSection}>
            + Add section
          </Button>
        </div>
      </section>

      {/* Questions builder */}
      <section className="chk-card" aria-label="Questions">
        <h3>Questions ({checklist.questions.length})</h3>

        {checklist.questions.map((q, idx) => (
          <BuilderQuestionRow
            key={q.id}
            index={idx}
            total={checklist.questions.length}
            question={q}
            sections={checklist.sections}
            checklistId={checklist.id}
            onEdit={onEdit}
          />
        ))}

        <div className="chk-builder-q">
          <div className="chk-builder-q-head">
            <span className="chk-builder-q-num">Add a new question</span>
          </div>
          <div className="chk-field">
            <label htmlFor="chk-new-q-prompt">Question prompt</label>
            <input
              id="chk-new-q-prompt"
              type="text"
              placeholder="Write the review question..."
              value={newQuestionPrompt}
              onChange={(e) => setNewQuestionPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddQuestion();
                }
              }}
            />
          </div>
          <div className="chk-builder-q-row">
            <div className="chk-field">
              <label htmlFor="chk-new-q-section">Section</label>
              <select
                id="chk-new-q-section"
                value={newQuestionSection}
                onChange={(e) => setNewQuestionSection(e.target.value)}
              >
                {checklist.sections.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="chk-field">
              <label htmlFor="chk-new-q-type">Answer type</label>
              <select
                id="chk-new-q-type"
                value={newQuestionType}
                onChange={(e) => setNewQuestionType(e.target.value as QuestionType)}
              >
                {QUESTION_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {QUESTION_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div className="chk-field" style={{ justifyContent: 'flex-end' }}>
              <Button kind="primary" onClick={handleAddQuestion}>
                + Add question
              </Button>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

type SectionRowProps = {
  name: string;
  count: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canRemove: boolean;
  onRename: (newName: string) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
};

function SectionRow({
  name,
  count,
  canMoveUp,
  canMoveDown,
  canRemove,
  onRename,
  onMoveUp,
  onMoveDown,
  onRemove,
}: SectionRowProps) {
  const [draft, setDraft] = useState(name);

  useEffect(() => {
    setDraft(name);
  }, [name]);

  function commit() {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== name) onRename(trimmed);
    else setDraft(name);
  }

  return (
    <div className="chk-section-row">
      <input
        type="text"
        aria-label={`Section name ${name}`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
      <span className="chk-section-count">
        {count} question{count === 1 ? '' : 's'}
      </span>
      <Button kind="subtle" disabled={!canMoveUp} onClick={onMoveUp} title="Move section up">
        ↑
      </Button>
      <Button kind="subtle" disabled={!canMoveDown} onClick={onMoveDown} title="Move section down">
        ↓
      </Button>
      <Button
        kind="danger"
        disabled={!canRemove}
        onClick={onRemove}
        title="Remove section (questions move to the first remaining section)"
      >
        Remove
      </Button>
    </div>
  );
}

type BuilderQuestionRowProps = {
  index: number;
  total: number;
  question: ChecklistQuestion;
  sections: string[];
  checklistId: string;
  onEdit: (edit: ChecklistEdit) => void;
};

function BuilderQuestionRow({
  index,
  total,
  question,
  sections,
  checklistId,
  onEdit,
}: BuilderQuestionRowProps) {
  const [choicesText, setChoicesText] = useState((question.choices ?? []).join('\n'));

  useEffect(() => {
    setChoicesText((question.choices ?? []).join('\n'));
  }, [question.choices]);

  function updateChoices(raw: string) {
    setChoicesText(raw);
    const list = raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    onEdit({
      change: 'updateQuestion',
      checklistId,
      questionId: question.id,
      patch: { choices: list },
    });
  }

  return (
    <div className="chk-builder-q">
      <div className="chk-builder-q-head">
        <span className="chk-builder-q-num">Question #{index + 1}</span>
        <div className="chk-builder-actions">
          <Button
            kind="subtle"
            disabled={index <= 0}
            onClick={() =>
              onEdit({
                change: 'reorderQuestion',
                checklistId,
                questionId: question.id,
                toIndex: index - 1,
              })
            }
            title="Move question up"
          >
            ↑
          </Button>
          <Button
            kind="subtle"
            disabled={index >= total - 1}
            onClick={() =>
              onEdit({
                change: 'reorderQuestion',
                checklistId,
                questionId: question.id,
                toIndex: index + 1,
              })
            }
            title="Move question down"
          >
            ↓
          </Button>
          <Button
            kind="danger"
            onClick={() =>
              onEdit({ change: 'removeQuestion', checklistId, questionId: question.id })
            }
          >
            Delete
          </Button>
        </div>
      </div>

      <div className="chk-field">
        <label htmlFor={`bq-prompt-${question.id}`}>Prompt</label>
        <textarea
          id={`bq-prompt-${question.id}`}
          rows={2}
          value={question.prompt}
          onChange={(e) =>
            onEdit({
              change: 'updateQuestion',
              checklistId,
              questionId: question.id,
              patch: { prompt: e.target.value },
            })
          }
        />
      </div>

      <div className="chk-builder-q-row">
        <div className="chk-field">
          <label htmlFor={`bq-sec-${question.id}`}>Section</label>
          <select
            id={`bq-sec-${question.id}`}
            value={question.section}
            onChange={(e) =>
              onEdit({
                change: 'updateQuestion',
                checklistId,
                questionId: question.id,
                patch: { section: e.target.value },
              })
            }
          >
            {sections.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <div className="chk-field">
          <label htmlFor={`bq-type-${question.id}`}>Answer type</label>
          <select
            id={`bq-type-${question.id}`}
            value={question.type}
            onChange={(e) =>
              onEdit({
                change: 'updateQuestion',
                checklistId,
                questionId: question.id,
                patch: { type: e.target.value as QuestionType },
              })
            }
          >
            {QUESTION_TYPES.map((t) => (
              <option key={t} value={t}>
                {QUESTION_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>

        <div className="chk-field">
          <label htmlFor={`bq-prio-${question.id}`}>Default priority</label>
          <select
            id={`bq-prio-${question.id}`}
            value={question.priority}
            onChange={(e) =>
              onEdit({
                change: 'updateQuestion',
                checklistId,
                questionId: question.id,
                patch: { priority: e.target.value as QuestionPriority },
              })
            }
          >
            {QUESTION_PRIORITIES.map((p) => (
              <option key={p || 'none'} value={p}>
                {QUESTION_PRIORITY_LABELS[p]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {question.type === 'select' && (
        <div className="chk-field">
          <label htmlFor={`bq-choices-${question.id}`}>Pick list choices (one per line)</label>
          <textarea
            id={`bq-choices-${question.id}`}
            rows={3}
            placeholder={'Option 1\nOption 2\nOption 3'}
            value={choicesText}
            onChange={(e) => updateChoices(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}

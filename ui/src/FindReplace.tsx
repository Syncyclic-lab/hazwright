// Study-wide Find & Replace dialog (Ctrl+F / Ctrl+H).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Action } from './api';
import { buildIndex, type Entries } from './model';
import {
  planReplace,
  SEARCH_KIND_LABELS,
  searchStudy,
  type JumpTarget,
  type ReplacePlan,
  type SearchArea,
  type SearchKind,
  type SearchMatch,
} from './search';
import { Button, Dialog } from './ui';
import './search.scss';

export type FindReplaceProps = {
  entries: Entries;
  /** Opens in Find mode (Ctrl+F) or Replace mode (Ctrl+H). */
  initialMode?: 'find' | 'replace';
  initialQuery?: string;
  onJump: (target: JumpTarget) => void;
  /** Sends a single Action to Rust. */
  onSend: (action: Action) => void;
  /** Optional batch sender when Wave 2 adds an atomic single-step ReplaceAll action. */
  onSendAll?: (actions: Action[], plan: ReplacePlan) => void;
  onClose: () => void;
};

const ALL_KINDS: SearchKind[] = [
  'node',
  'deviation',
  'cause',
  'consequence',
  'safeguard',
  'recommendation',
  'column',
  'lopa',
  'layer',
  'modifier',
];

function previewReplace(match: SearchMatch, replacement: string): string {
  return (
    match.fullText.slice(0, match.matchStart) +
    replacement +
    match.fullText.slice(match.matchEnd)
  );
}

export function FindReplace({
  entries,
  initialMode = 'find',
  initialQuery = '',
  onJump,
  onSend,
  onSendAll,
  onClose,
}: FindReplaceProps) {
  const [mode, setMode] = useState<'find' | 'replace'>(initialMode);
  const [query, setQuery] = useState(initialQuery);
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [area, setArea] = useState<'all' | SearchArea>('all');
  const [selectedKinds, setSelectedKinds] = useState<SearchKind[]>([]);
  const [nodeFilter, setNodeFilter] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  const activeRowRef = useRef<HTMLDivElement>(null);

  const nodes = useMemo(() => buildIndex(entries).nodes, [entries]);

  const matches = useMemo(
    () =>
      searchStudy(entries, query, {
        matchCase,
        wholeWord,
        areas: area === 'all' ? undefined : [area],
        kinds: selectedKinds.length ? selectedKinds : undefined,
        nodeId: nodeFilter || undefined,
      }),
    [entries, query, matchCase, wholeWord, area, selectedKinds, nodeFilter],
  );

  // Keep activeIndex in bounds whenever results change.
  const clampedIndex = matches.length ? Math.min(activeIndex, matches.length - 1) : 0;
  const activeMatch = matches[clampedIndex];

  useEffect(() => {
    setConfirmingAll(false);
    setStatusMessage('');
  }, [query, replacement, matchCase, wholeWord, area, selectedKinds, nodeFilter, mode]);

  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [clampedIndex, matches.length]);

  const replacePlan = useMemo(
    () => (mode === 'replace' && query ? planReplace(matches, replacement, entries) : null),
    [mode, query, matches, replacement, entries],
  );

  const toggleKind = (kind: SearchKind) => {
    setSelectedKinds((prev) =>
      prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind],
    );
    setActiveIndex(0);
  };

  const moveSelection = (delta: number) => {
    if (!matches.length) return;
    setActiveIndex((prev) => (prev + delta + matches.length) % matches.length);
  };

  const jumpTo = (match: SearchMatch) => {
    onJump(match.target);
  };

  const handleReplaceOne = (match: SearchMatch) => {
    const plan = planReplace([match], replacement, entries);
    if (!plan.actions.length) {
      setStatusMessage(plan.skipped[0]?.reason ?? 'Nothing to replace for this match.');
      return;
    }
    for (const action of plan.actions) onSend(action);
    setStatusMessage(
      plan.affectedSharedCount
        ? `Replaced ${match.ref ?? match.fieldLabel} across ${match.affectedCauses} causes.`
        : `Replaced 1 match.`,
    );
  };

  const executeReplaceAll = () => {
    if (!replacePlan || !replacePlan.actions.length) return;
    if (onSendAll) {
      onSendAll(replacePlan.actions, replacePlan);
    } else {
      for (const action of replacePlan.actions) onSend(action);
    }
    setConfirmingAll(false);
    const skippedNote = replacePlan.skipped.length ? ` (${replacePlan.skipped.length} skipped)` : '';
    setStatusMessage(
      `Replaced ${replacePlan.totalReplacements} ${replacePlan.totalReplacements === 1 ? 'match' : 'matches'}${skippedNote}.`,
    );
  };

  const handleReplaceAllClick = () => {
    if (!replacePlan || !replacePlan.actions.length) return;
    // Ask for confirmation inside the dialog when shared items or warnings are involved.
    if (replacePlan.warnings.length > 0 && !confirmingAll) {
      setConfirmingAll(true);
      return;
    }
    executeReplaceAll();
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!matches.length) return;
      if (event.shiftKey) {
        const next = (clampedIndex - 1 + matches.length) % matches.length;
        setActiveIndex(next);
        jumpTo(matches[next]!);
      } else {
        jumpTo(matches[clampedIndex]!);
        setActiveIndex((clampedIndex + 1) % matches.length);
      }
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSelection(-1);
    }
  };

  const primaryLabel =
    mode === 'replace'
      ? confirmingAll
        ? 'Confirm replace all'
        : `Replace all${replacePlan && replacePlan.totalReplacements ? ` (${replacePlan.totalReplacements})` : ''}`
      : 'Jump to match';

  return (
    <Dialog
      title={mode === 'replace' ? 'Find and replace' : 'Find in study'}
      primaryText={primaryLabel}
      secondaryText="Close"
      primaryDisabled={mode === 'replace' ? !replacePlan?.actions.length : !matches.length}
      onPrimary={() => {
        if (mode === 'replace') handleReplaceAllClick();
        else if (activeMatch) jumpTo(activeMatch);
      }}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className="find-replace">
        <div className="fr-mode-row" role="tablist" aria-label="Search mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'find'}
            className={`fr-tab${mode === 'find' ? ' active' : ''}`}
            onClick={() => setMode('find')}
          >
            Find
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'replace'}
            className={`fr-tab${mode === 'replace' ? ' active' : ''}`}
            onClick={() => setMode('replace')}
          >
            Replace
          </button>
          <span className="fr-count" aria-live="polite">
            {!query
              ? 'Type to search nodes, causes, items & LOPA'
              : matches.length
                ? `${clampedIndex + 1} of ${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`
                : 'No matches'}
          </span>
        </div>

        <div className="fr-inputs">
          <label className="fr-field">
            <span>Find</span>
            <input
              type="search"
              data-autofocus
              aria-label="Find text"
              placeholder="Search wording, tag number, or note…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleInputKeyDown}
            />
          </label>
          {mode === 'replace' && (
            <label className="fr-field">
              <span>Replace</span>
              <input
                type="text"
                aria-label="Replacement text"
                placeholder="Replacement wording"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter' && activeMatch) {
                    e.preventDefault();
                    if (eventIsShift(e)) moveSelection(-1);
                    else handleReplaceOne(activeMatch);
                  }
                }}
              />
            </label>
          )}
        </div>

        <div className="fr-options">
          <label className="fr-check">
            <input
              type="checkbox"
              checked={matchCase}
              onChange={(e) => setMatchCase(e.target.checked)}
            />
            Match case
          </label>
          <label className="fr-check">
            <input
              type="checkbox"
              checked={wholeWord}
              onChange={(e) => setWholeWord(e.target.checked)}
            />
            Whole word
          </label>
          <label className="fr-select-inline">
            <span>Area</span>
            <select
              aria-label="Filter by area"
              value={area}
              onChange={(e) => {
                setArea(e.target.value as 'all' | SearchArea);
                setActiveIndex(0);
              }}
            >
              <option value="all">All</option>
              <option value="hazop">HAZOP</option>
              <option value="lopa">LOPA</option>
            </select>
          </label>
          <label className="fr-select-inline">
            <span>Node</span>
            <select
              aria-label="Filter by node"
              value={nodeFilter}
              onChange={(e) => {
                setNodeFilter(e.target.value);
                setActiveIndex(0);
              }}
            >
              <option value="">All nodes</option>
              {nodes.map((node, i) => (
                <option key={node.id} value={node.id}>
                  Node {i + 1}: {node.text || '(unnamed)'}
                </option>
              ))}
            </select>
          </label>
          <div className="fr-nav-btns">
            <Button
              kind="subtle"
              aria-label="Previous match"
              disabled={!matches.length}
              onClick={() => {
                const next = (clampedIndex - 1 + matches.length) % matches.length;
                setActiveIndex(next);
                jumpTo(matches[next]!);
              }}
            >
              ↑ Prev
            </Button>
            <Button
              kind="subtle"
              aria-label="Next match"
              disabled={!matches.length}
              onClick={() => {
                const next = (clampedIndex + 1) % matches.length;
                setActiveIndex(next);
                jumpTo(matches[next]!);
              }}
            >
              ↓ Next
            </Button>
          </div>
        </div>

        <div className="fr-kinds" role="group" aria-label="Filter by field type">
          {ALL_KINDS.map((kind) => {
            const on = selectedKinds.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={on}
                className={`fr-chip${on ? ' active' : ''}`}
                onClick={() => toggleKind(kind)}
              >
                {SEARCH_KIND_LABELS[kind]}
              </button>
            );
          })}
          {selectedKinds.length > 0 && (
            <button type="button" className="fr-chip clear" onClick={() => setSelectedKinds([])}>
              Clear filters
            </button>
          )}
        </div>

        {statusMessage && (
          <p className="fr-status" role="status">
            {statusMessage}
          </p>
        )}

        {mode === 'replace' && replacePlan && replacePlan.warnings.length > 0 && (
          <div className={`fr-warnings${confirmingAll ? ' confirm' : ''}`} role="alert">
            <strong>{confirmingAll ? 'Review before replacing all:' : 'Notes for replace all:'}</strong>
            <ul>
              {replacePlan.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            {confirmingAll && (
              <p className="fr-confirm-hint">
                Click <strong>Confirm replace all</strong> below to apply these changes.
              </p>
            )}
          </div>
        )}

        <div className="fr-results" role="listbox" aria-label="Search matches">
          {!query && <p className="fr-empty">Enter text to search across nodes, deviations, causes, consequences, shared items, custom columns, and LOPA sheets.</p>}
          {query && !matches.length && <p className="fr-empty">No matches found for “{query}”.</p>}
          {matches.map((match, i) => {
            const active = i === clampedIndex;
            const beforeSnippet = match.snippet.text.slice(0, match.snippet.start);
            const hitText = match.snippet.text.slice(match.snippet.start, match.snippet.end);
            const afterSnippet = match.snippet.text.slice(match.snippet.end);
            return (
              <div
                key={match.id}
                ref={active ? activeRowRef : undefined}
                role="option"
                aria-selected={active}
                className={`fr-row${active ? ' active' : ''}`}
                onClick={() => setActiveIndex(i)}
                onDoubleClick={() => jumpTo(match)}
              >
                <div className="fr-row-head">
                  <span className="fr-kind">{match.fieldLabel}</span>
                  <span className="fr-context">{match.context}</span>
                  {match.shared && (
                    <span className="fr-badge warn" title={`Affects ${match.affectedCauses} causes`}>
                      Shared · {match.affectedCauses} causes
                    </span>
                  )}
                  {!match.replaceable && (
                    <span className="fr-badge muted" title={match.readOnlyReason}>
                      Find only
                    </span>
                  )}
                  <span className="fr-row-actions">
                    <Button
                      kind="subtle"
                      onClick={(e) => {
                        e.stopPropagation();
                        jumpTo(match);
                      }}
                    >
                      Jump
                    </Button>
                    {mode === 'replace' && (
                      <Button
                        kind="subtle"
                        disabled={!match.replaceable}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleReplaceOne(match);
                        }}
                      >
                        Replace
                      </Button>
                    )}
                  </span>
                </div>
                <p className="fr-snippet">
                  {beforeSnippet}
                  <mark>{hitText}</mark>
                  {afterSnippet}
                </p>
                {mode === 'replace' && active && match.replaceable && (
                  <p className="fr-preview">
                    <span>After: </span>
                    {previewReplace(match, replacement) || <em>(empty)</em>}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <p className="fr-hint">
          Enter to jump next · Shift+Enter previous · ↑ ↓ to browse · Esc to close
        </p>
      </div>
    </Dialog>
  );
}

function eventIsShift(event: React.KeyboardEvent<HTMLInputElement>) {
  return event.shiftKey;
}

// The risk rating of one entry at one stage: pick a severity (one per consequence
// category) and a frequency, and the team's matrix gives the rank. The rank is also
// a button that opens the matrix itself, a second way to choose the same values.
//
// Each severity and the frequency is a box with a list. It can be typed in, but what
// is typed applies only on Enter or Tab, and only when the whole entry is a level's
// code or name; otherwise the old value stays and the box says "No such level". So a
// sentence typed into the wrong place ("Check the trip") never changes a rating.
//
// To put a rating on any screen:
//   <RiskCell matrix={matrixOf(entries)} entry={cause} stage={stage}
//             onRate={(values) => send({ do: 'setValues', id: cause.id, values })} />
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { step } from './Cell';
import { WritingContext } from './writing';
import { frequencyWords } from '../study/lopa';
import type { Entry } from '../study/model';
import {
  afterPick,
  arrive,
  chipText,
  clearValues,
  codesStartingWith,
  flushCode,
  frequencyMeaning,
  levelLabel,
  likelihoodKey,
  NO_SUCH_LEVEL,
  placeBeside,
  rankAt,
  rankSource,
  ratingOf,
  readEntry,
  severityKey,
  severityMeaning,
  textOn,
  typeCode,
  type CodePick,
  type CodeState,
  type Level,
  type Matrix,
  type Named,
  type Visit,
} from '../study/risk';
import './risk.scss';

/** What the matrix shows about LOPA, on screens where a LOPA sheet can be started. */
export type LopaLink = {
  /** The target frequency for one severity, in words. */
  target: (severity: string) => string | null;
  open: () => void;
};

type Props = {
  matrix: Matrix;
  entry: Entry;
  stage: Named;
  /** The name the first box answers to when the screen moves the cursor (`data-cell`). */
  cell?: string;
  selected?: boolean;
  onRate: (values: Record<string, string>) => void;
  lopa?: LopaLink;
  onSelectCell?: (cell: string) => void;
  onNavigate?: (from: string, dir: 'up' | 'down' | 'left' | 'right') => void;
};

/** How often a frequency level is, in the team's own way of writing numbers. */
function useFrequencyMeaning() {
  const writing = useContext(WritingContext);
  return (level: Level) => frequencyMeaning(level, (perYear) => frequencyWords(perYear, writing));
}

export function RiskCell(props: Props) {
  const howOften = useFrequencyMeaning();
  const { matrix, entry, stage, cell, selected, onRate, onSelectCell, onNavigate } = props;
  const [open, setOpen] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const rating = ratingOf(matrix, entry, stage.id);
  const risk = rating.worst?.risk;
  const several = matrix.categories.length > 1;
  const compactMulti = matrix.categories.length > 3;
  const hasAny = Boolean(rating.worst || rating.likelihood || Object.keys(rating.severities).length > 0);
  const buttonText = hasAny ? chipText(rating) : 'Rate…';
  const name = cell ?? `${entry.id}:risk:${stage.id}`;
  const tooltip = risk?.action || 'Open the risk matrix';

  const onSetMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('input, button')) return;
    onSelectCell?.(name);
  };

  if (compactMulti) {
    const ratedCats = matrix.categories.filter((c) => Boolean(rating.severities[c.id]));
    const ratedSummary = rankSource(matrix, rating);
    const fullTipLines = [
      ...ratedCats.map((c) => `${c.name}: ${levelLabel(rating.severities[c.id]!)}`),
      ...(rating.likelihood ? [`Frequency: ${levelLabel(rating.likelihood)}`] : []),
      ...(risk?.action ? [risk.action] : []),
    ];
    const compactTip = fullTipLines.length > 0 ? fullTipLines.join(' · ') : `${stage.name}: Click or press Enter to rate all ${matrix.categories.length} categories`;

    return (
      <div
        className={selected ? 'rating-set is-compact-multi is-cell-selected' : 'rating-set is-compact-multi'}
        data-selected={selected ? 'true' : undefined}
        onMouseDown={onSetMouseDown}
      >
        <button
          ref={chip}
          type="button"
          data-cell={name}
          data-compact-risk="true"
          className={risk ? 'rating compact-risk-chip' : 'rating empty compact-risk-chip'}
          style={risk && { background: risk.color, color: textOn(risk.color) }}
          aria-label={`${stage.name}: ${hasAny ? chipText(rating) : 'not rated'}. Open categories`}
          aria-haspopup="dialog"
          aria-expanded={catOpen || open}
          title={compactTip}
          onFocus={() => onSelectCell?.(name)}
          onClick={() => {
            onSelectCell?.(name);
            setCatOpen((v) => !v);
          }}
          onKeyDown={(event) => {
            const plain = !event.ctrlKey && !event.metaKey;
            if (
              onNavigate &&
              plain &&
              !event.altKey &&
              (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight')
            ) {
              event.preventDefault();
              onNavigate(
                name,
                event.key === 'ArrowUp'
                  ? 'up'
                  : event.key === 'ArrowDown'
                    ? 'down'
                    : event.key === 'ArrowLeft'
                      ? 'left'
                      : 'right',
              );
              return;
            }
            if (plain && !event.altKey && event.key === 'Tab') {
              event.preventDefault();
              step(event.currentTarget, event.shiftKey ? -1 : 1);
              return;
            }
            if (
              plain &&
              ((event.key === 'Enter' && !event.shiftKey) ||
                event.key === ' ' ||
                (event.altKey && event.key === 'ArrowDown'))
            ) {
              event.preventDefault();
              event.stopPropagation();
              setCatOpen(true);
              return;
            }
            if (plain && !event.altKey && event.key.length === 1) {
              event.preventDefault();
            }
          }}
        >
          <span className="compact-risk-main">{buttonText}</span>
          {ratedSummary && <span className="compact-risk-sub">{ratedSummary}</span>}
        </button>
        {catOpen && chip.current && (
          <CategoryPopover
            matrix={matrix}
            stage={stage}
            rating={rating}
            name={name}
            anchor={chip.current}
            onRate={onRate}
            onOpenMatrix={() => {
              setCatOpen(false);
              setOpen(true);
            }}
            onClose={() => {
              setCatOpen(false);
              requestAnimationFrame(() => chip.current?.focus());
            }}
          />
        )}
        {open && <Flyout {...props} anchor={chip.current!} onClose={() => setOpen(false)} />}
      </div>
    );
  }

  return (
    <div
      className={[several ? 'rating-set several' : 'rating-set', selected ? 'is-cell-selected' : ''].filter(Boolean).join(' ')}
      data-selected={selected ? 'true' : undefined}
      onMouseDown={onSetMouseDown}
    >
      {matrix.categories.map((category, at) => {
        const boxCell = at === 0 ? name : `${name}:s:${category.id}`;
        return (
          <LevelBox
            key={category.id}
            cell={boxCell}
            caption={several ? category.name : 'Sev'}
            label={`${stage.name} severity: ${category.name}`}
            levels={matrix.severities}
            chosen={rating.severities[category.id]}
            meaning={(level) => severityMeaning(level, category.id)}
            onSet={(id) => onRate({ [severityKey(stage.id, category.id)]: id })}
            onSelect={onSelectCell ? () => onSelectCell(boxCell) : undefined}
            onNavigate={onNavigate ? (dir) => onNavigate(boxCell, dir) : undefined}
          />
        );
      })}
      <LevelBox
        cell={`${name}:l`}
        caption="Freq"
        label={`${stage.name} frequency`}
        levels={matrix.likelihoods}
        chosen={rating.likelihood}
        meaning={howOften}
        onSet={(id) => onRate({ [likelihoodKey(stage.id)]: id })}
        onSelect={onSelectCell ? () => onSelectCell(`${name}:l`) : undefined}
        onNavigate={onNavigate ? (dir) => onNavigate(`${name}:l`, dir) : undefined}
      />
      <button
        ref={chip}
        type="button"
        tabIndex={-1}
        className={risk ? 'rating' : 'rating empty'}
        style={risk && { background: risk.color, color: textOn(risk.color) }}
        aria-label={`${stage.name}: ${risk ? chipText(rating) : 'not rated'}. Open the risk matrix`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={tooltip}
        onClick={() => {
          onSelectCell?.(name);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            return;
          }
          // #1: Prevent stray printable keys (including Space) from opening the flyout
          // or changing a rating if the user starts typing a sentence while focused here.
          if (event.key.length === 1) {
            event.preventDefault();
          }
        }}
      >
        {buttonText}
      </button>
      {open && <Flyout {...props} anchor={chip.current!} onClose={() => setOpen(false)} />}
    </div>
  );
}

function CategoryPopover({
  matrix,
  stage,
  rating,
  name,
  anchor,
  onRate,
  onOpenMatrix,
  onClose,
}: {
  matrix: Matrix;
  stage: Named;
  rating: ReturnType<typeof ratingOf>;
  name: string;
  anchor: HTMLElement;
  onRate: (values: Record<string, string>) => void;
  onOpenMatrix: () => void;
  onClose: () => void;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const howOften = useFrequencyMeaning();
  /** The level the cursor or the mouse is on, in words. */
  const [pointed, setPointed] = useState<{ name: string; means: string } | null>(null);
  const point = (meaning: (level: Level) => string) => (level: Level | undefined) =>
    setPointed(level ? { name: levelLabel(level), means: meaning(level) } : null);
  const explained =
    matrix.severities.some((level) => matrix.categories.some((c) => severityMeaning(level, c.id))) ||
    matrix.likelihoods.some(howOften);
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number }>({ left: 8, top: 8 });
  const risk = rating.worst?.risk;

  useLayoutEffect(() => {
    const el = popRef.current;
    if (!el) return;
    const fit = () => {
      setPlace(
        placeBeside(
          anchor.getBoundingClientRect(),
          { width: Math.max(el.offsetWidth, 320), height: Math.max(el.scrollHeight, el.offsetHeight) },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [anchor]);

  useEffect(() => {
    const firstInput = popRef.current?.querySelector<HTMLInputElement>('input.level-entry');
    firstInput?.focus();
  }, []);

  return createPortal(
    <div className="flyout-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={popRef}
        className="risk-categories-popover"
        role="dialog"
        aria-modal="true"
        aria-label={`${stage.name} categories`}
        style={place}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="risk-cat-head">
          <strong>{stage.name}</strong>
          {risk && (
            <span className="risk-cat-rank" style={{ background: risk.color, color: textOn(risk.color) }}>
              {chipText(rating)}
            </span>
          )}
          <button type="button" className="close" onClick={onClose}>
            Done
          </button>
        </div>
        {explained && (
          <p className="means" role="status">
            {pointed?.means && (
              <>
                <strong>{pointed.name}.</strong> {pointed.means}
                {matrix.examples && <small> (example)</small>}
              </>
            )}
          </p>
        )}
        <div className="risk-cat-boxes rating-set">
          {matrix.categories.map((category, at) => {
            const meaning = (level: Level) => severityMeaning(level, category.id);
            const boxCell = at === 0 ? `${name}:pop:s:${category.id}` : `${name}:s:${category.id}`;
            return (
              <LevelBox
                key={category.id}
                cell={boxCell}
                caption={category.name}
                label={`${stage.name} severity: ${category.name}`}
                levels={matrix.severities}
                chosen={rating.severities[category.id]}
                meaning={meaning}
                onPoint={point(meaning)}
                onSet={(id) => onRate({ [severityKey(stage.id, category.id)]: id })}
              />
            );
          })}
          <LevelBox
            cell={`${name}:l`}
            caption="Frequency"
            label={`${stage.name} frequency`}
            levels={matrix.likelihoods}
            chosen={rating.likelihood}
            meaning={howOften}
            onPoint={point(howOften)}
            onSet={(id) => onRate({ [likelihoodKey(stage.id)]: id })}
          />
        </div>
        <div className="risk-cat-foot">
          <button type="button" className="risk-cat-matrix-btn" onClick={onOpenMatrix}>
            Open full matrix…
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ---- One severity, or the frequency ----

type BoxProps = {
  cell: string;
  caption: string;
  label: string;
  levels: Level[];
  chosen: Level | undefined;
  /** What a level means, or nothing when nobody has written it. */
  meaning: (level: Level) => string;
  /** Told which level the cursor or the mouse is on. */
  onPoint?: (level: Level | undefined) => void;
  /** A level's id, or '' to clear. */
  onSet: (id: string) => void;
  onSelect?: () => void;
  onNavigate?: (dir: 'up' | 'down' | 'left' | 'right') => void;
};

/** The list's choices: "Clear" first, as the empty choice of a plain list, then the levels. */
type Choice = { id: string; text: string; level?: Level };

function LevelBox({ cell, caption, label, levels, chosen, meaning, onPoint, onSet, onSelect, onNavigate }: BoxProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [message, setMessage] = useState('');
  const [listPlace, setListPlace] = useState<{ left: number; top?: number; bottom?: number; width: number }>();
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const choices: Choice[] = [
    { id: '', text: 'Clear' },
    ...levels.map((level) => ({ id: level.id, text: levelLabel(level), level })),
  ];
  const shown = chosen ? levelLabel(chosen) : '';
  const typedMatch = draft !== null ? readEntry(levels, draft) : null;
  const matchIndex = typedMatch?.kind === 'set' ? choices.findIndex((c) => c.level === typedMatch.level) : -1;

  const pointedAt = active >= 0 ? choices[active]!.level : typedMatch?.kind === 'set' ? typedMatch.level : chosen;
  useEffect(() => {
    if (document.activeElement === input.current) onPoint?.(pointedAt);
  }, [pointedAt]);

  // A message goes away by itself after a few seconds.
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 4000);
    return () => clearTimeout(timer);
  }, [message]);

  // The list is drawn over the page, below the box (or above it near the bottom), and closes on scrolling.
  useLayoutEffect(() => {
    if (!listOpen || !input.current) return;
    const r = input.current.getBoundingClientRect();
    const width = Math.max(r.width, 180);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const below = window.innerHeight - r.bottom;
    setListPlace(below >= 200 || below >= r.top ? { left, top: r.bottom + 2, width } : { left, bottom: window.innerHeight - r.top + 2, width });
    const close = (event: Event) => {
      if (event.target instanceof Node && document.getElementById(listId)?.contains(event.target)) return;
      setListOpen(false);
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [listOpen, listId]);

  const reset = () => {
    setDraft(null);
    setListOpen(false);
    setActive(-1);
  };

  const apply = (choice: Choice) => {
    reset();
    setMessage('');
    if (choice.id !== (chosen?.id ?? '')) onSet(choice.id);
  };

  /** Enter or Tab: true when the entry was accepted (or untouched), false when rejected. */
  const settle = (): boolean => {
    if (listOpen && active >= 0) {
      apply(choices[active]!);
      return true;
    }
    if (draft === null) {
      reset();
      return true;
    }
    const result = readEntry(levels, draft);
    if (result.kind === 'set') {
      apply(choices.find((c) => c.level === result.level)!);
      return true;
    }
    if (result.kind === 'clear') {
      apply(choices[0]!);
      return true;
    }
    if (result.kind === 'keep') {
      reset();
      return true;
    }
    // Nothing partial ever applies: the old value stays, and the box says why.
    reset();
    setMessage(NO_SUCH_LEVEL);
    return false;
  };

  const move = (by: number) => {
    const from = active >= 0 ? active : matchIndex >= 0 ? matchIndex : choices.findIndex((c) => c.level === chosen);
    const next = listOpen ? Math.max(0, Math.min(choices.length - 1, from + by)) : Math.max(0, from);
    setListOpen(true);
    setActive(next);
    setDraft(choices[next]!.text === 'Clear' ? '' : choices[next]!.text);
    setMessage('');
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const plain = !event.ctrlKey && !event.metaKey;
    if (
      onNavigate &&
      plain &&
      !event.altKey &&
      !listOpen &&
      draft === null &&
      (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      event.preventDefault();
      const dir =
        event.key === 'ArrowDown'
          ? 'down'
          : event.key === 'ArrowUp'
            ? 'up'
            : event.key === 'ArrowLeft'
              ? 'left'
              : 'right';
      onNavigate(dir);
      return;
    }
    if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      if (event.altKey && !listOpen) {
        event.stopPropagation();
        const from = matchIndex >= 0 ? matchIndex : choices.findIndex((c) => c.level === chosen);
        setListOpen(true);
        setActive(Math.max(0, from));
        setMessage('');
      } else {
        move(event.key === 'ArrowDown' ? 1 : -1);
      }
    } else if (plain && !event.altKey && (event.key === 'PageDown' || event.key === 'PageUp') && listOpen) {
      event.preventDefault();
      move(event.key === 'PageDown' ? choices.length : -choices.length);
    } else if (event.key === 'Enter' && plain && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (settle()) step(event.currentTarget, 1);
      else requestAnimationFrame(() => input.current?.select());
    } else if (event.key === 'Tab' && plain && !event.altKey) {
      event.preventDefault();
      if (settle()) step(event.currentTarget, event.shiftKey ? -1 : 1);
      else requestAnimationFrame(() => input.current?.select());
    } else if (event.key === 'Escape' && (listOpen || draft !== null || message)) {
      event.preventDefault();
      event.stopPropagation();
      reset();
      setMessage('');
      requestAnimationFrame(() => input.current?.select());
    }
  };

  const tip = chosen
    ? [levelLabel(chosen), meaning(chosen)].filter(Boolean).join(': ')
    : `${caption}: not chosen. Type a code or name and press Enter, or press Down for the list.`;

  return (
    <div className="level-box">
      <span className="caption" title={caption} aria-hidden="true">
        {caption}
      </span>
      <div className={message ? 'combo has-message' : 'combo'}>
        <input
          ref={input}
          type="text"
          className="choice-box level-entry"
          role="combobox"
          aria-label={label}
          aria-autocomplete="none"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-activedescendant={listOpen && active >= 0 ? `${listId}-${active}` : undefined}
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? `${listId}-message` : undefined}
          data-cell={cell}
          data-dirty={draft !== null ? 'true' : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="—"
          title={tip}
          value={draft ?? shown}
          onFocus={(event) => {
            onSelect?.();
            onPoint?.(pointedAt);
            event.currentTarget.select();
          }}
          onClick={() => {
            if (!listOpen) {
              setListOpen(true);
              setActive(-1);
            }
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            setActive(-1);
            setMessage('');
            setListOpen(true);
          }}
          onKeyDown={onKeyDown}
          onBlur={reset}
        />
        <button
          type="button"
          className="combo-toggle"
          tabIndex={-1}
          aria-label={`Show the list: ${label}`}
          onMouseDown={(event) => {
            event.preventDefault();
            input.current?.focus();
            if (listOpen) reset();
            else {
              setListOpen(true);
              setActive(-1);
            }
          }}
        />
        {message && (
          <span className="level-message no-such-level" id={`${listId}-message`} role="alert">
            {message}
          </span>
        )}
      </div>
      {listOpen &&
        listPlace &&
        createPortal(
          <ul
            className="level-list"
            role="listbox"
            id={listId}
            aria-label={label}
            style={listPlace}
            onMouseDown={(event) => event.preventDefault()}
          >
            {choices.map((choice, at) => (
              <li
                key={choice.id || 'clear'}
                id={`${listId}-${at}`}
                role="option"
                aria-selected={at === active}
                title={(choice.level && meaning(choice.level)) || undefined}
                className={[
                  choice.id ? '' : 'clear',
                  choice.level && choice.level === chosen ? 'current' : '',
                  at === matchIndex && active < 0 ? 'match' : '',
                ]
                  .filter(Boolean)
                  .join(' ') || undefined}
                onMouseEnter={() => setActive(at)}
                onClick={() => apply(choice)}
              >
                {choice.id ? choice.text : chosen ? `Clear (${chosen.code})` : 'Clear'}
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </div>
  );
}

// ---- The matrix window ----

type FlyoutProps = Props & { anchor: HTMLElement; onClose: () => void };

/** A part code waits for its second key with no time limit; a whole code that could grow waits this long. */
const CODE_WAIT_MS = 650;

function Flyout({ matrix, entry, stage, onRate, lopa, anchor, onClose }: FlyoutProps) {
  const howOften = useFrequencyMeaning();
  const rating = ratingOf(matrix, entry, stage.id);
  const [categoryId, setCategoryId] = useState(matrix.categories[0]?.id ?? '');
  const [pointed, setPointed] = useState<{ severity: Level; likelihood: Level } | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number }>({ left: 8, top: 8 });
  const [waitingFor, setWaitingFor] = useState('');
  const category = matrix.categories.find((c) => c.id === categoryId) ?? matrix.categories[0]!;
  const chosenSeverity = rating.severities[category.id];
  const chosenLikelihood = rating.likelihood;
  const first = arrive(Boolean(chosenSeverity), Boolean(chosenLikelihood));
  const codes = useRef<CodeState>(first.codes);
  const visit = useRef<Visit>(first.visit);
  const likelihoodChosen = useRef(false);
  /** Values chosen in this window that the study has not sent back yet. */
  const fresh = useRef<{ severities: Record<string, boolean>; likelihood: boolean }>({ severities: {}, likelihood: false });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLDivElement>(null);

  // Stays beside its button and inside the window, however much its text grows.
  useLayoutEffect(() => {
    const element = box.current!;
    const fit = () => {
      const natural = Math.max(element.scrollHeight, element.offsetHeight);
      setPlace(
        placeBeside(
          anchor.getBoundingClientRect(),
          { width: element.offsetWidth, height: natural },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    };
    fit();
    const watch = new ResizeObserver(fit);
    for (const part of element.children) watch.observe(part);
    window.addEventListener('resize', fit);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [anchor, categoryId]);

  // Take the cursor on opening, and give it back to the button on closing.
  useLayoutEffect(() => {
    box.current?.focus();
    return () => {
      clearTimeout(timer.current);
      anchor.focus();
    };
  }, [anchor]);

  const switchCategory = (nextId: string) => {
    clearTimeout(timer.current);
    setWaitingFor('');
    setCategoryId(nextId);
    const hasSeverity = Boolean(rating.severities[nextId] || fresh.current.severities[nextId]);
    const hasLikelihood = Boolean(rating.likelihood || fresh.current.likelihood);
    const next = arrive(hasSeverity, hasLikelihood);
    visit.current = next.visit;
    // #A: the next number typed is read as this category's severity, never as the frequency.
    codes.current = next.codes;
  };

  const choose = (values: { severity?: Level; likelihood?: Level }) => {
    onRate({
      ...(values.severity && { [severityKey(stage.id, category.id)]: values.severity.id }),
      ...(values.likelihood && { [likelihoodKey(stage.id)]: values.likelihood.id }),
    });
    if (values.severity) {
      visit.current.severity = true;
      fresh.current.severities[category.id] = true;
    }
    if (values.likelihood) {
      visit.current.likelihood = true;
      fresh.current.likelihood = true;
    }
    const next = afterPick({
      categories: matrix.categories.map((c) => c.id),
      current: category.id,
      hasSeverity: Boolean(chosenSeverity || fresh.current.severities[category.id]),
      hasLikelihood: Boolean(chosenLikelihood || fresh.current.likelihood),
      visit: visit.current,
      likelihoodChosen: likelihoodChosen.current,
    });
    if (values.likelihood) likelihoodChosen.current = true;
    if (next === 'close') onClose();
    else if (next !== 'stay') switchCategory(next.go);
  };

  const run = (picks: CodePick[]) => {
    // Two codes finished by one key apply one after the other.
    for (const pick of picks) choose(pick.axis === 'severity' ? { severity: pick.level } : { likelihood: pick.level });
  };

  const clear = (what: { category: string } | 'likelihood' | 'all') => {
    onRate(clearValues(matrix, stage.id, what));
    if (what === 'all' || what === 'likelihood') fresh.current.likelihood = false;
    if (what === 'all') fresh.current.severities = {};
    else if (what !== 'likelihood') delete fresh.current.severities[what.category];
    visit.current = { severity: false, likelihood: false, hadBoth: false };
    codes.current = { ...codes.current, buffer: '' };
    setWaitingFor('');
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') return onClose();
    if (event.key === 'Backspace' && codes.current.buffer) {
      event.preventDefault();
      clearTimeout(timer.current);
      codes.current = { ...codes.current, buffer: '' };
      setWaitingFor('');
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.key.length !== 1 || event.key === ' ') return;
    clearTimeout(timer.current);
    const result = typeCode(matrix, codes.current, event.key);
    if (result.picks.length || result.waiting) event.preventDefault();
    codes.current = result.state;
    setWaitingFor(result.waiting ? result.state.buffer : '');
    if (result.waiting && result.expires) {
      timer.current = setTimeout(() => {
        const done = flushCode(matrix, codes.current);
        codes.current = done.state;
        setWaitingFor('');
        run(done.picks);
      }, CODE_WAIT_MS);
    }
    run(result.picks);
  };

  // Draw the grid the way the team draws it, worst or most frequent at the top.
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse();
  const across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const pair = (row: Level, column: Level) =>
    matrix.severityOnRows ? { severity: row, likelihood: column } : { severity: column, likelihood: row };

  // The panel describes the square being pointed at, or else the one chosen.
  const severity = pointed?.severity ?? chosenSeverity;
  const likelihood = pointed?.likelihood ?? chosenLikelihood;
  const severityMeans = severity && severityMeaning(severity, category.id);
  const likelihoodMeans = likelihood && howOften(likelihood);
  const rank = severity && likelihood && rankAt(matrix, likelihood.id, severity.id);
  const lit = (level: Level) => (level === severity || level === likelihood ? 'lit' : undefined);
  const target = severity && lopa?.target(severity.id);
  const several = matrix.categories.length > 1;
  const could = codesStartingWith(matrix, waitingFor);

  return createPortal(
    <div className="flyout-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="picker"
        role="dialog"
        aria-modal="true"
        aria-label={`Risk matrix: ${stage.name}`}
        tabIndex={-1}
        ref={box}
        style={place}
        onKeyDown={onKeyDown}
      >
        <div className="title">
          <h2>{stage.name}</h2>
          <span className="keys-hint" aria-live="polite">
            {waitingFor
              ? `Typed “${waitingFor.toUpperCase()}”: type the rest of ${could.join(' or ')}`
              : `Type the codes: ${matrix.severities.at(-1)?.code ?? ''} then ${matrix.likelihoods[0]?.code ?? ''}`}
          </span>
          <button type="button" className="close" onClick={onClose}>
            Done
          </button>
        </div>
        {several && (
          <div className="tabs" role="group" aria-label="Consequence category">
            {matrix.categories.map((c) => (
              <button type="button" key={c.id} aria-pressed={c.id === category.id} onClick={() => switchCategory(c.id)}>
                {c.name} <small>{rating.severities[c.id]?.code ?? '–'}</small>
              </button>
            ))}
          </div>
        )}
        <div className="body-row">
          <table className="pick" onMouseLeave={() => setPointed(null)}>
            <tbody>
              {down.map((row) => (
                <tr key={row.id}>
                  <th scope="row" className={lit(row)}>
                    {levelLabel(row)}
                  </th>
                  {across.map((column) => {
                    const square = pair(row, column);
                    const here = rankAt(matrix, square.likelihood.id, square.severity.id)!;
                    return (
                      <td key={column.id}>
                        <button
                          type="button"
                          className="pick-cell"
                          style={{ background: here.color, color: textOn(here.color) }}
                          aria-pressed={square.severity === chosenSeverity && square.likelihood === chosenLikelihood}
                          aria-label={`${square.severity.name}, ${square.likelihood.name}: ${here.name}`}
                          onMouseEnter={() => setPointed(square)}
                          onFocus={() => setPointed(square)}
                          onClick={() => choose(square)}
                        >
                          <span className="pick-code">
                            {square.severity.code}
                            {square.likelihood.code}
                          </span>
                          <span className="pick-rank">{here.name}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <td />
                {across.map((column) => (
                  <th scope="col" key={column.id} className={lit(column)}>
                    {levelLabel(column)}
                  </th>
                ))}
              </tr>
            </tbody>
          </table>
          <aside role="status">
            <p className="result">
              {rank ? `${severity.code}${likelihood.code} · ${rank.name}` : 'Pick a severity and a frequency'}
            </p>
            {severityMeans && (
              <p className="means">
                <strong>Severity {levelLabel(severity)}.</strong> {severityMeans}
              </p>
            )}
            {likelihoodMeans && (
              <p className="means">
                <strong>Frequency {levelLabel(likelihood)}.</strong> {likelihoodMeans}
              </p>
            )}
            {matrix.examples && (severityMeans || likelihoodMeans) && (
              <p className="example">Example wording. Change it in Study setup, Risk matrix.</p>
            )}
            {rank && rank.action && <p>{rank.action}</p>}
            {lopa && (
              <div className="lopa-link">
                {target && <p>LOPA target for this severity: {target}.</p>}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    lopa.open();
                  }}
                >
                  Open LOPA for this cause
                </button>
              </div>
            )}
            <div className="clear-row">
              <button type="button" disabled={!chosenSeverity} onClick={() => clear({ category: category.id })}>
                {several ? `Clear ${category.name}` : 'Clear severity'}
              </button>
              <button type="button" disabled={!chosenLikelihood} onClick={() => clear('likelihood')}>
                Clear frequency
              </button>
              <button type="button" onClick={() => clear('all')}>
                Clear rating
              </button>
            </div>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  );
}

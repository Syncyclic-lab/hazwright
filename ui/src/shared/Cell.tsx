// One editable cell of the worksheet:
// Enter and Tab save what was typed & step on; Down first picks earlier wording or a tag;
// Escape keeps the words and leaves the box; Ctrl+E toggles shared scope.
// Typing on a selected cell takes the place of its words, and then Escape brings them back.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { fitSoon } from './fit';
import { useSyncedText } from './useSyncedText';
import { breakAtSlashes, withoutBreaks } from './wrap';
import type { Entry } from '../study/model';
import { suggestTags, type TagCatalogEntry } from '../study/tags';
import { activeTagTokenAt, tagToInsert } from './tag-typing';

type Props = {
  cell: string;
  label: string;
  value: string;
  restored?: string;
  isAdd?: boolean;
  placeholder?: string;
  /** How the value reads while nobody is typing in it, such as a number in the team's own style. */
  display?: string;
  suggestions?: (typed: string) => Entry[];
  usage?: Pick<Map<string, number>, 'get'>;
  usageLabel?: (count: number) => string;
  tagCatalog?: TagCatalogEntry[];
  preferredNodeId?: string;
  shared?: { count: number; causes: () => string[] };
  managedSelection?: boolean;
  /** For a list with one thing on each line: Shift+Enter starts a line, and lines are kept. */
  keepLines?: boolean;
  /** Escape puts the old words back instead of keeping what was typed. */
  escapeCancels?: boolean;
  selected?: boolean;
  editing?: boolean;
  onSelectCell?: () => void;
  onStartEdit?: () => boolean | void;
  onExitEdit?: () => void;
  onNavigateGrid?: (dir: 'up' | 'down' | 'left' | 'right') => void;
  onCommit: (text: string, everywhere: boolean) => void;
  onDraft: (cell: string, text: string | null) => void;
  onFocusText: (text: string) => void;
};

/** Moves the cursor to the next or previous box. False when there is none. */
export function step(from: HTMLElement, by: number): boolean {
  const cells = [...document.querySelectorAll<HTMLElement>('[data-cell]')];
  const next = cells[cells.indexOf(from) + by];
  next?.focus();
  return Boolean(next);
}

/** Stray spaces out. With `keepLines`, each line stays a line. */
export function tidyText(typed: string, keepLines = false): string {
  const tidy = (text: string) => text.trim().replace(/\s+/g, ' ');
  return keepLines ? typed.split('\n').map(tidy).join('\n').trim() : tidy(typed);
}

export const Cell = memo(
  function Cell(props: Props) {
    const [text, setText] = useSyncedText(props.value, props.restored);
    const [choice, setChoice] = useState(-1);
    const [tagChoice, setTagChoice] = useState(-1);
    const [tagDismissed, setTagDismissed] = useState(false);
    const [cursorPos, setCursorPos] = useState(0);
    const [focused, setFocused] = useState(false);
    const [everywhere, setEverywhere] = useState(false);
    const [sharedTitle, setSharedTitle] = useState<string>();
    const wrap = useRef<HTMLDivElement>(null);
    const box = useRef<HTMLTextAreaElement>(null);
    const skipBlur = useRef(false);
    /** The words being typed took the place of the old ones, so Escape brings those back. */
    const replacing = useRef(false);
    const isEditing = !props.managedSelection || Boolean(props.editing);
    const dirty = text !== props.value;
    // Only while it cannot be typed in, so the break points never reach the study.
    const readOnly = Boolean(props.managedSelection && !isEditing);
    const shown = props.display !== undefined && !focused && !dirty ? props.display : readOnly ? breakAtSlashes(text) : text;
    const list = focused && isEditing && dirty && props.suggestions ? props.suggestions(text) : [];

    const activeTagToken = useMemo(
      () => (!focused || !isEditing || list.length > 0 || tagDismissed || !props.tagCatalog?.length ? null : activeTagTokenAt(text, cursorPos)),
      [focused, isEditing, list.length, tagDismissed, props.tagCatalog, text, cursorPos],
    );

    const tagList = useMemo(() => {
      const token = activeTagToken?.token;
      if (!token || !props.tagCatalog?.length) return [];
      const matches = suggestTags(token, props.tagCatalog, props.preferredNodeId, 6);
      return matches.length === 1 && matches[0]!.tag === token.toUpperCase() ? [] : matches;
    }, [activeTagToken, props.tagCatalog, props.preferredNodeId]);

    useEffect(() => setSharedTitle(undefined), [props.cell, props.shared?.count]);

    const loadSharedTitle = () => {
      if (props.shared && sharedTitle === undefined) setSharedTitle(`Used by: ${props.shared.causes().join('; ')}`);
    };

    useLayoutEffect(() => {
      if (box.current) fitSoon(box.current);
    }, [shown]);

    // The cursor moves as the tag is drawn. A frame later would be too late: keys pressed
    // in between went to the end of the box, and the rest then landed in the middle of them.
    const cursorAfterTag = useRef<number | null>(null);
    useLayoutEffect(() => {
      const at = cursorAfterTag.current;
      if (at === null) return;
      cursorAfterTag.current = null;
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });

    const insertTag = (tag: string) => {
      if (!activeTagToken) return;
      const nextText = `${text.slice(0, activeTagToken.start)}${tag}${text.slice(activeTagToken.end)}`;
      const nextCursor = activeTagToken.start + tag.length;
      setText(nextText);
      setTagChoice(-1);
      setTagDismissed(true);
      setCursorPos(nextCursor);
      props.onDraft(props.cell, nextText);
      props.onFocusText(nextText);
      cursorAfterTag.current = nextCursor;
    };

    const commit = (typed: string) => {
      const chosen = tidyText(typed, props.keepLines);
      replacing.current = false;
      setChoice(-1);
      setTagChoice(-1);
      // Words nobody touched are left exactly as they are stored.
      if (chosen === props.value || typed === props.value) {
        if (text !== props.value) setText(props.value);
        return;
      }
      setText(props.isAdd ? '' : chosen);
      props.onCommit(chosen, everywhere);
      setEverywhere(false);
    };

    /**
     * Opens the words for typing, with the cursor at the end. `typed` is the letter that opened them, and
     * takes their place. All before the next key, or a quick Enter would go to the cell and be lost.
     */
    const enterEdit = (typed?: string): void => {
      const el = box.current;
      if (!el || (isEditing && document.activeElement === el)) return;
      if (!isEditing) {
        let refused = false;
        flushSync(() => {
          props.onSelectCell?.();
          refused = props.onStartEdit?.() === false;
        });
        if (refused) return wrap.current?.focus();
      }
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      if (typed === undefined) return;
      replacing.current = true;
      setText(typed);
      setChoice(-1);
      setTagChoice(-1);
      setCursorPos(typed.length);
      props.onDraft(props.cell, typed);
      props.onFocusText(typed);
    };

    const onWrapperKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.target !== wrap.current) return;
      if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        enterEdit();
      } else if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (box.current) step(box.current, e.shiftKey ? -1 : 1);
      } else if (e.key === 'ArrowUp' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        props.onNavigateGrid?.('up');
      } else if (e.key === 'ArrowDown' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        props.onNavigateGrid?.('down');
      } else if (e.key === 'ArrowLeft' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        props.onNavigateGrid?.('left');
      } else if (e.key === 'ArrowRight' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        props.onNavigateGrid?.('right');
      } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        enterEdit(e.key);
      }
    };

    /** Out of the words and onto the cell. What was typed is already saved, or put back. */
    const leave = (el: HTMLTextAreaElement) => {
      skipBlur.current = true;
      setChoice(-1);
      setTagChoice(-1);
      setTagDismissed(true);
      setEverywhere(false);
      props.onSelectCell?.();
      props.onExitEdit?.();
      if (wrap.current) wrap.current.focus();
      else el.blur();
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (props.shared && e.ctrlKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setEverywhere((on) => !on);
      } else if (e.key === 'ArrowDown' && list.length) {
        e.preventDefault();
        setChoice((c) => Math.min(c + 1, list.length - 1));
      } else if (e.key === 'ArrowUp' && list.length && choice >= 0) {
        e.preventDefault();
        setChoice((c) => c - 1);
      } else if (e.key === 'ArrowDown' && tagList.length) {
        e.preventDefault();
        setTagChoice((c) => Math.min(c + 1, tagList.length - 1));
      } else if (e.key === 'ArrowUp' && tagList.length && tagChoice >= 0) {
        e.preventDefault();
        setTagChoice((c) => c - 1);
      } else if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        const tag = tagToInsert(e.key, e.shiftKey, tagList, tagChoice);
        if (tag) return insertTag(tag.tag);
        const picked = choice >= 0 ? list[choice]?.text : undefined;
        commit(picked ?? text);
        skipBlur.current = true;
        if (!step(e.currentTarget, e.shiftKey ? -1 : 1) && props.managedSelection) leave(e.currentTarget);
      } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey) {
        e.preventDefault();
        const tag = tagToInsert(e.key, false, tagList, tagChoice);
        if (tag) return insertTag(tag.tag);
        const picked = choice >= 0 ? list[choice]?.text : undefined;
        const chosen = picked ?? text;
        if (props.isAdd && chosen.trim()) commit(chosen);
        else {
          if (picked !== undefined) {
            commit(picked);
            skipBlur.current = true;
          }
          if (!step(e.currentTarget, 1) && props.managedSelection) {
            if (picked === undefined) commit(text);
            leave(e.currentTarget);
          }
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (tagList.length && tagChoice >= 0) {
          setTagChoice(-1);
          setTagDismissed(true);
          return;
        }
        if (props.isAdd) {
          setText(props.value);
          setChoice(-1);
          setTagChoice(-1);
          setTagDismissed(true);
          setEverywhere(false);
          skipBlur.current = true;
          props.onDraft(props.cell, null);
          props.onFocusText('');
          e.currentTarget.blur();
          return;
        }
        // A02: Escape exits text editing while maintaining all typed text and highlighting the cell.
        if (props.escapeCancels || replacing.current) {
          replacing.current = false;
          setText(props.value);
          props.onFocusText(props.value);
        } else commit(text);
        props.onDraft(props.cell, null);
        leave(e.currentTarget);
      }
    };

    const className = [
      'cell',
      props.shared ? 'is-shared' : '',
      props.selected ? 'is-cell-selected' : '',
      props.managedSelection && isEditing && focused ? 'is-cell-editing' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        ref={wrap}
        className={className}
        data-cell-box={props.cell}
        data-selected={props.selected ? 'true' : undefined}
        data-editing={props.managedSelection && isEditing && focused ? 'true' : undefined}
        tabIndex={-1}
        onKeyDown={onWrapperKeyDown}
        onMouseDown={(e) => {
          // A right click selects too, or the web view would start editing and show its own menu.
          if (!props.managedSelection || isEditing || e.button === 1) return;
          if ((e.target as HTMLElement).closest('button, .scope, .suggestions')) return;
          e.preventDefault();
          if (e.button === 0 && e.detail >= 2) {
            enterEdit();
            return;
          }
          props.onSelectCell?.();
          wrap.current?.focus();
        }}
        onDoubleClick={() => {
          if (props.managedSelection) enterEdit();
        }}
      >
        {focused && isEditing && props.shared && (
          <div className="scope" role="group" aria-label="Where a change applies">
            {[false, true].map((all) => (
              <button
                type="button"
                key={String(all)}
                tabIndex={-1}
                aria-pressed={everywhere === all}
                title={all ? (sharedTitle ?? `Used by ${props.shared!.count} causes`) : 'The other causes keep the old words'}
                onMouseEnter={all ? loadSharedTitle : undefined}
                onFocus={all ? loadSharedTitle : undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setEverywhere(all)}
              >
                {all ? `Edit everywhere (${props.shared!.count})` : 'Only this row'}
              </button>
            ))}
            <kbd>Ctrl+E</kbd>
          </div>
        )}
        <textarea
          ref={box}
          rows={1}
          data-cell={props.cell}
          data-dirty={dirty || undefined}
          aria-label={props.label}
          placeholder={props.placeholder}
          value={shown}
          readOnly={readOnly}
          spellCheck={focused && isEditing}
          onChange={(e) => {
            const val = withoutBreaks(e.target.value);
            setText(val);
            setChoice(-1);
            setTagChoice(-1);
            setTagDismissed(false);
            setCursorPos(e.target.selectionStart ?? val.length);
            props.onDraft(props.cell, val);
            props.onFocusText(val);
          }}
          onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? text.length)}
          onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? text.length)}
          onFocus={(e) => {
            if (props.managedSelection && !isEditing && props.onStartEdit?.() === false) {
              props.onSelectCell?.();
              wrap.current?.focus();
              return;
            }
            // Shown at once, so that selecting the words on the way in selects what will be edited.
            if (props.display !== undefined) flushSync(() => setFocused(true));
            else setFocused(true);
            setTagDismissed(false);
            setCursorPos(e.currentTarget.selectionStart ?? text.length);
            props.onSelectCell?.();
            props.onFocusText(text);
          }}
          onBlur={(e) => {
            setFocused(false);
            setTagChoice(-1);
            if (skipBlur.current) {
              skipBlur.current = false;
              return;
            }
            if (document.activeElement !== e.currentTarget) {
              commit(text);
              if (props.managedSelection) props.onExitEdit?.();
            }
          }}
          onKeyDown={onKeyDown}
        />
        {list.length > 0 && (
          <ul className="suggestions" role="listbox" aria-label="Earlier wording">
            {list.map((item, i) => {
              const count = props.usage?.get(item.id) ?? 0;
              return (
                <li
                  key={item.id}
                  role="option"
                  aria-selected={i === choice}
                  onMouseDown={(e) => { e.preventDefault(); commit(item.text); }}
                >
                  {item.text}
                  <small>{props.usageLabel ? props.usageLabel(count) : `Used by ${count} cause(s)`}</small>
                </li>
              );
            })}
          </ul>
        )}
        {list.length === 0 && tagList.length > 0 && (
          <ul className="suggestions tag-suggestions" role="listbox" aria-label="Tag suggestions">
            {tagList.map((item, i) => (
              <li
                key={item.tag}
                role="option"
                aria-selected={i === tagChoice}
                onMouseDown={(e) => { e.preventDefault(); insertTag(item.tag); }}
              >
                <strong>{item.tag}</strong>
                <small>{item.parsed.category}{item.inPid ? ' · P&ID' : ''}</small>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  },
  (a, b) =>
    a.cell === b.cell &&
    a.value === b.value &&
    a.label === b.label &&
    a.restored === b.restored &&
    a.isAdd === b.isAdd &&
    a.placeholder === b.placeholder &&
    a.display === b.display &&
    a.preferredNodeId === b.preferredNodeId &&
    a.managedSelection === b.managedSelection &&
    a.selected === b.selected &&
    a.editing === b.editing &&
    (a.shared?.count ?? 0) === (b.shared?.count ?? 0) &&
    a.tagCatalog === b.tagCatalog,
);

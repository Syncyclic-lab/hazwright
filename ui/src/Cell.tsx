// One editable cell of the worksheet.
//   Enter       save and go to the next cell
//   Shift+Tab / Tab   previous or next cell (the browser does this)
//   Down, Enter pick an earlier wording from the list
//   Escape      put the text back as it was
//   Ctrl+E      for a shared wording: change it everywhere, or only on this row
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fit } from './fit';
import type { Entry } from './model';
import { suggestTags, type TagCatalogEntry } from './tags';

type Props = {
  cell: string; // unique name, used to move the cursor and to restore half-typed text
  label: string;
  value: string;
  restored?: string; // half-typed text recovered from the last session
  isAdd?: boolean; // an empty cell that adds a new entry each time
  placeholder?: string;
  suggestions?: (typed: string) => Entry[];
  usage?: Map<string, number>;
  /** Study-wide normalized tag catalog for non-intrusive inline tag autocomplete. */
  tagCatalog?: TagCatalogEntry[];
  /** Current node ID to rank local tags first in autocomplete. */
  preferredNodeId?: string;
  /** Set when other causes use these words too: how many, and which. */
  shared?: { count: number; causes: () => string[] };
  /** `everywhere` is only ever true for a shared wording. */
  onCommit: (text: string, everywhere: boolean) => void;
  onDraft: (cell: string, text: string | null) => void;
  onFocusText: (text: string) => void;
};

/** Extracts a tag-like token immediately before the cursor (e.g. `PSV`, `LT-`, `LSHH`, `PT`). */
function extractActiveTagToken(value: string, cursor: number): { token: string; start: number; end: number } | null {
  if (cursor < 2 || cursor > value.length) return null;
  const before = value.slice(0, cursor);
  const match = /(?:^|[\s([,;:/])([A-Za-z]{1,5}(?:[-_][0-9A-Za-z]*)?)$/.exec(before);
  if (!match) return null;
  const token = match[1];
  if (token.length < 2) return null;
  return { token, start: cursor - token.length, end: cursor };
}

/** Moves the cursor to the next or previous cell on screen. */
export function step(from: HTMLElement, by: number) {
  const cells = [...document.querySelectorAll<HTMLElement>('[data-cell]')];
  cells[cells.indexOf(from) + by]?.focus();
}

export function Cell(props: Props) {
  const [text, setText] = useState(props.restored ?? props.value);
  const [choice, setChoice] = useState(-1);
  const [tagChoice, setTagChoice] = useState(-1);
  const [tagDismissed, setTagDismissed] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const [focused, setFocused] = useState(false);
  // Changing only this row is the careful choice, so it is where every edit starts.
  const [everywhere, setEverywhere] = useState(false);
  const [sharedTitle, setSharedTitle] = useState<string | undefined>(undefined);
  const box = useRef<HTMLTextAreaElement>(null);
  const saved = useRef(props.value);
  const dirty = text !== props.value;
  const list = focused && dirty && props.suggestions ? props.suggestions(text) : [];

  const activeTagToken = useMemo(() => {
    if (!focused || list.length > 0 || tagDismissed || !props.tagCatalog?.length) return null;
    return extractActiveTagToken(text, cursorPos);
  }, [focused, list.length, tagDismissed, props.tagCatalog, text, cursorPos]);

  const tagList = useMemo(() => {
    if (!activeTagToken || !props.tagCatalog?.length) return [];
    const matches = suggestTags(activeTagToken.token, props.tagCatalog, props.preferredNodeId, 6);
    if (matches.length === 1 && matches[0].tag === activeTagToken.token.toUpperCase()) return [];
    return matches;
  }, [activeTagToken, props.tagCatalog, props.preferredNodeId]);

  useEffect(() => {
    setSharedTitle(undefined);
  }, [props.cell, props.shared?.count]);

  const loadSharedTitle = () => {
    if (props.shared && sharedTitle === undefined) {
      setSharedTitle(`Used by: ${props.shared.causes().join('; ')}`);
    }
  };

  // Follow changes made elsewhere (undo, rewording), but never overwrite typing.
  useEffect(() => {
    if (saved.current !== props.value) {
      setText((current) => (current === saved.current ? props.value : current));
      saved.current = props.value;
    }
  }, [props.value]);

  // Grow the box to fit its text, where the style sheet cannot.
  useLayoutEffect(() => {
    if (box.current) fit(box.current);
  }, [text]);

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
    requestAnimationFrame(() => {
      if (box.current) {
        box.current.focus();
        box.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const commit = (typed: string) => {
    // The same tidying the study file does, so the cell and the file always agree.
    const chosen = typed.split(/\s+/).filter(Boolean).join(' ');
    setChoice(-1);
    setTagChoice(-1);
    if (chosen === props.value) setText(props.value);
    if (chosen === props.value) return;
    setText(props.isAdd ? '' : chosen);
    // The safety copy is left alone: the study file drops it in the same step that saves
    // these words, so a save that fails leaves it in place.
    props.onCommit(chosen, everywhere);
    setEverywhere(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // While a Japanese or Chinese word is being put together, the keys belong to the input method.
    if (event.nativeEvent.isComposing) return;
    if (props.shared && event.ctrlKey && event.key.toLowerCase() === 'e') {
      event.preventDefault();
      setEverywhere((on) => !on);
    } else if (event.key === 'ArrowDown' && list.length) {
      event.preventDefault();
      setChoice((c) => Math.min(c + 1, list.length - 1));
    } else if (event.key === 'ArrowUp' && list.length && choice >= 0) {
      event.preventDefault();
      setChoice((c) => c - 1);
    } else if (event.key === 'ArrowDown' && tagList.length) {
      event.preventDefault();
      setTagChoice((c) => Math.min(c + 1, tagList.length - 1));
    } else if (event.key === 'ArrowUp' && tagList.length && tagChoice >= 0) {
      event.preventDefault();
      setTagChoice((c) => c - 1);
    } else if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && tagList.length) {
      event.preventDefault();
      insertTag(tagList[Math.max(0, tagChoice)].tag);
    } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && tagList.length && tagChoice >= 0) {
      event.preventDefault();
      insertTag(tagList[tagChoice].tag);
    } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey) {
      // Enter keeps exactly what was typed, unless a suggestion was chosen with the arrows.
      event.preventDefault();
      const chosen = list[choice]?.text ?? text;
      // A new entry is saved and the cursor stays, ready for the next one.
      // Otherwise move on, and leaving the cell saves it (so it is saved only once).
      if (props.isAdd && chosen.trim()) commit(chosen);
      else step(event.currentTarget, 1);
    } else if (event.key === 'Escape') {
      if (tagList.length && tagChoice >= 0) {
        event.preventDefault();
        setTagChoice(-1);
        setTagDismissed(true);
        return;
      }
      event.preventDefault();
      setText(props.value);
      setChoice(-1);
      setTagChoice(-1);
      setTagDismissed(true);
      setEverywhere(false);
      props.onDraft(props.cell, null);
    }
  };

  return (
    <div className={props.shared ? 'cell is-shared' : 'cell'}>
      {focused && props.shared && (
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
              onMouseDown={(event) => event.preventDefault()} // the cursor stays in the box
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
        value={text}
        spellCheck={focused} // checking hundreds of boxes at once is slow
        onChange={(event) => {
          setText(event.target.value);
          setChoice(-1);
          setTagChoice(-1);
          setTagDismissed(false);
          setCursorPos(event.target.selectionStart ?? event.target.value.length);
          props.onDraft(props.cell, event.target.value);
          props.onFocusText(event.target.value);
        }}
        onClick={(event) => {
          setCursorPos(event.currentTarget.selectionStart ?? text.length);
        }}
        onKeyUp={(event) => {
          setCursorPos(event.currentTarget.selectionStart ?? text.length);
        }}
        onFocus={(event) => {
          setFocused(true);
          setTagDismissed(false);
          setCursorPos(event.currentTarget.selectionStart ?? text.length);
          props.onFocusText(text);
        }}
        onBlur={(event) => {
          setFocused(false);
          setTagChoice(-1);
          // Switching to another window also "blurs" the box. That must not save half a sentence.
          if (document.activeElement !== event.currentTarget) commit(text);
        }}
        onKeyDown={onKeyDown}
      />
      {list.length > 0 && (
        <ul className="suggestions" role="listbox" aria-label="Earlier wording">
          {list.map((item, i) => (
            <li
              key={item.id}
              role="option"
              aria-selected={i === choice}
              // mousedown, not click, so the pick happens before the box loses focus
              onMouseDown={(event) => {
                event.preventDefault();
                commit(item.text);
              }}
            >
              {item.text}
              <small>Used by {props.usage?.get(item.id) ?? 0} cause(s)</small>
            </li>
          ))}
        </ul>
      )}
      {list.length === 0 && tagList.length > 0 && (
        <ul className="suggestions tag-suggestions" role="listbox" aria-label="Tag suggestions">
          {tagList.map((item, i) => (
            <li
              key={item.tag}
              role="option"
              aria-selected={i === tagChoice}
              onMouseDown={(event) => {
                event.preventDefault();
                insertTag(item.tag);
              }}
            >
              <strong>{item.tag}</strong>
              <small>
                {item.parsed.category}
                {item.inPid ? ' · P&ID' : ''}
              </small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

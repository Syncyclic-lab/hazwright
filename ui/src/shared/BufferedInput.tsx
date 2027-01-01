import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type TextareaHTMLAttributes,
} from 'react';

type CommonProps = {
  value: string;
  onCommit: (value: string) => void;
  /** Optional key that forces resyncing from `value` even if focused (e.g. selected record ID). */
  resetKey?: string | number;
  /** Trim leading/trailing whitespace only when committing on blur or Enter (never while typing). */
  trimOnBlur?: boolean;
  /** Debounce pause in ms before committing while still focused. Set to 0 to disable debounced commits. Default 800. */
  debounceMs?: number;
  /** Optional callback for live local draft changes without committing to study state. */
  onDraftChange?: (draft: string) => void;
};

export type BufferedInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'defaultValue'> &
  CommonProps & {
    /** Commit when pressing Enter. Defaults to true. */
    commitOnEnter?: boolean;
  };

export type BufferedTextareaProps = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value' | 'onChange' | 'defaultValue'
> &
  CommonProps;

function useBufferedText(
  value: string,
  onCommit: (value: string) => void,
  resetKey: string | number | undefined,
  trimOnBlur: boolean,
  debounceMs: number,
  onDraftChange?: (draft: string) => void,
) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);
  const draftRef = useRef(value);
  const lastCommittedRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  const trimOnBlurRef = useRef(trimOnBlur);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevResetKeyRef = useRef(resetKey);

  onCommitRef.current = onCommit;
  trimOnBlurRef.current = trimOnBlur;

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  // Resync immediately if resetKey changes (switching to a different record).
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      clearTimer();
      draftRef.current = value;
      lastCommittedRef.current = value;
      setDraft(value);
    }
  }, [resetKey, value]);

  // Sync from incoming `value` prop ONLY while blurred, so async saves or undo/redo
  // never overwrite active typing or jump the cursor.
  useEffect(() => {
    if (!focusedRef.current) {
      clearTimer();
      draftRef.current = value;
      lastCommittedRef.current = value;
      setDraft(value);
    }
  }, [value]);

  // Flush any uncommitted edit on unmount (e.g. tab switch) so edits aren't lost.
  useEffect(() => {
    return () => {
      clearTimer();
      const raw = draftRef.current;
      const finalVal = trimOnBlurRef.current ? raw.trim() : raw;
      if (finalVal !== lastCommittedRef.current) {
        lastCommittedRef.current = finalVal;
        onCommitRef.current(finalVal);
      }
    };
  }, []);

  const commitNow = (shouldTrim: boolean) => {
    clearTimer();
    const raw = draftRef.current;
    const finalVal = shouldTrim ? raw.trim() : raw;
    if (shouldTrim && finalVal !== raw) {
      draftRef.current = finalVal;
      setDraft(finalVal);
    }
    if (finalVal !== lastCommittedRef.current) {
      lastCommittedRef.current = finalVal;
      onCommitRef.current(finalVal);
    }
  };

  const handleChange = (next: string) => {
    draftRef.current = next;
    setDraft(next);
    onDraftChange?.(next);
    clearTimer();
    if (debounceMs > 0) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        // Never trim during a debounced mid-typing pause; preserve trailing spaces.
        commitNow(false);
      }, debounceMs);
    }
  };

  const handleFocus = () => {
    focusedRef.current = true;
  };

  const handleBlur = () => {
    focusedRef.current = false;
    commitNow(trimOnBlurRef.current);
  };

  return { draft, handleChange, handleFocus, handleBlur, commitNow };
}

/** Escape keeps the words and leaves the box, as in a worksheet cell (Cell.tsx). Leaving saves them. */
const leaveOnEscape = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
  if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) event.currentTarget.blur();
};

export const BufferedInput = forwardRef<HTMLInputElement, BufferedInputProps>(function BufferedInput(
  {
    value,
    onCommit,
    resetKey,
    trimOnBlur = false,
    debounceMs = 800,
    commitOnEnter = true,
    onDraftChange,
    onFocus,
    onBlur,
    onKeyDown,
    ...rest
  },
  ref,
) {
  const { draft, handleChange, handleFocus, handleBlur, commitNow } = useBufferedText(
    value,
    onCommit,
    resetKey,
    trimOnBlur,
    debounceMs,
    onDraftChange,
  );

  return (
    <input
      {...rest}
      ref={ref}
      value={draft}
      onChange={(e) => handleChange(e.target.value)}
      onFocus={(e: FocusEvent<HTMLInputElement>) => {
        handleFocus();
        onFocus?.(e);
      }}
      onBlur={(e: FocusEvent<HTMLInputElement>) => {
        handleBlur();
        onBlur?.(e);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (commitOnEnter && e.key === 'Enter' && !e.nativeEvent.isComposing) {
          commitNow(trimOnBlur);
        }
        onKeyDown?.(e);
        leaveOnEscape(e);
      }}
    />
  );
});

export const BufferedTextarea = forwardRef<HTMLTextAreaElement, BufferedTextareaProps>(function BufferedTextarea(
  {
    value,
    onCommit,
    resetKey,
    trimOnBlur = false,
    debounceMs = 800,
    onDraftChange,
    onFocus,
    onBlur,
    onKeyDown,
    ...rest
  },
  ref,
) {
  const { draft, handleChange, handleFocus, handleBlur } = useBufferedText(
    value,
    onCommit,
    resetKey,
    trimOnBlur,
    debounceMs,
    onDraftChange,
  );

  return (
    <textarea
      {...rest}
      ref={ref}
      value={draft}
      onChange={(e) => handleChange(e.target.value)}
      onFocus={(e: FocusEvent<HTMLTextAreaElement>) => {
        handleFocus();
        onFocus?.(e);
      }}
      onBlur={(e: FocusEvent<HTMLTextAreaElement>) => {
        handleBlur();
        onBlur?.(e);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
        onKeyDown?.(e);
        leaveOnEscape(e);
      }}
    />
  );
});

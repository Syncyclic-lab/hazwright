import { useEffect, useRef, useState } from 'react';

/**
 * Local text-input state synchronized with an external persisted value without
 * losing unsaved typing and without suffering the stale-ref closure race (Audit-3 C1).
 *
 * When `externalValue` changes from what was previously saved, local `text` updates
 * ONLY if the user has not edited away from that previous saved value.
 */
export function useSyncedText(externalValue: string, initialOverride?: string) {
  const [text, setText] = useState(initialOverride ?? externalValue);
  const saved = useRef(externalValue);

  useEffect(() => {
    const previous = saved.current;
    if (previous !== externalValue) {
      saved.current = externalValue;
      setText((cur) => (cur === previous ? externalValue : cur));
    }
  }, [externalValue]);

  return [text, setText] as const;
}

// A small text box for settings. It saves when you press Enter or move away,
// and Escape puts the old words back.
import { useEffect, useRef, useState } from 'react';

type Props = {
  label: string;
  value: string;
  onCommit: (text: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
};

export function Field({ label, value, onCommit, placeholder, disabled, className }: Props) {
  const [text, setText] = useState(value);
  const saved = useRef(value);

  // Follow changes made elsewhere, such as Undo, but never overwrite typing.
  useEffect(() => {
    const previous = saved.current;
    if (previous !== value) {
      saved.current = value;
      setText((current) => (current === previous ? value : current));
    }
  }, [value]);

  const commit = () => {
    const tidy = text.split(/\s+/).filter(Boolean).join(' ');
    if (tidy !== value) onCommit(tidy);
    else setText(value);
  };

  return (
    <input
      className={className ? `field ${className}` : 'field'}
      aria-label={label}
      title={label}
      placeholder={placeholder}
      disabled={disabled}
      value={text}
      data-dirty={text !== value || undefined}
      onChange={(event) => setText(event.target.value)}
      onBlur={(event) => {
        // Switching to another window also "blurs" the box. That must not save half a word.
        if (document.activeElement !== event.currentTarget) commit();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter' && !event.ctrlKey) event.currentTarget.blur();
        else if (event.key === 'Escape') setText(value);
      }}
    />
  );
}

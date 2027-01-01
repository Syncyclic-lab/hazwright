// A small text box for settings. It saves when you press Enter or Escape, or move away.
import { useSyncedText } from './useSyncedText';

type Props = {
  label: string;
  value: string;
  onCommit: (text: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
};

export function Field({ label, value, onCommit, placeholder, disabled, className }: Props) {
  const [text, setText] = useSyncedText(value);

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
        // Escape keeps the words, as it does in a worksheet cell (Cell.tsx). Undo puts the old ones back.
        if ((event.key === 'Enter' && !event.ctrlKey) || event.key === 'Escape') event.currentTarget.blur();
      }}
    />
  );
}

// The Ctrl+K box: every action in the program, found by typing part of its name.
import { useEffect, useRef, useState } from 'react';

export type Command = { name: string; keys?: string; run: () => void };

export function Commands({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const words = query.toLowerCase().split(/\s+/);
  const found = commands.filter((c) => words.every((word) => c.name.toLowerCase().includes(word)));

  useEffect(() => input.current?.focus(), []);
  // The braces matter. Newer Windows and Chrome return a Promise from scrollIntoView,
  // and React stops the whole screen if an effect returns anything but a function.
  useEffect(() => {
    document.querySelector('.commands [aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [choice]);

  const run = (command: Command | undefined) => {
    onClose();
    command?.run();
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="commands" role="dialog" aria-modal="true" aria-label="Command box">
        <input
          ref={input}
          aria-label="Type a command"
          placeholder="Type a command, such as “go to node” or “copy”"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setChoice(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return; // an input method is still using the keys
            if (e.key === 'ArrowDown') setChoice(Math.min(choice + 1, found.length - 1));
            else if (e.key === 'ArrowUp') setChoice(Math.max(choice - 1, 0));
            else if (e.key === 'Enter') run(found[choice]);
            else if (e.key === 'Escape') onClose();
            else return;
            e.preventDefault();
          }}
        />
        <ul role="listbox">
          {found.map((command, i) => (
            <li key={command.name} role="option" aria-selected={i === choice} onMouseDown={() => run(command)}>
              <span>{command.name}</span>
              <kbd>{command.keys}</kbd>
            </li>
          ))}
          {!found.length && <li>No command matches.</li>}
        </ul>
      </div>
    </div>
  );
}

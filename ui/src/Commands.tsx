// The Ctrl+K box: every action in the program, found by typing part of its name,
// under headings, with the keys that do the same thing.
import { useEffect, useRef, useState } from 'react';
import { find, grouped, keycaps, type Command } from './command-list';
import './commands.scss';

export type { Command };

export function Commands({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const groups = grouped(find(commands, query));
  const found = groups.flatMap((group) => group.commands); // the order on screen, for the arrow keys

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

  let at = 0;
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="commands" role="dialog" aria-modal="true" aria-label="Command box">
        <input
          ref={input}
          role="combobox"
          aria-label="Type a command"
          aria-expanded="true"
          aria-controls="command-list"
          aria-activedescendant={found[choice] ? `command-${choice}` : undefined}
          placeholder="Search commands, nodes or deviations"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setChoice(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return; // an input method is still using the keys
            if (e.key === 'ArrowDown') setChoice(Math.max(0, Math.min(choice + 1, found.length - 1)));
            else if (e.key === 'ArrowUp') setChoice(Math.max(choice - 1, 0));
            else if (e.key === 'Enter') run(found[choice]);
            else if (e.key === 'Escape') onClose();
            else return;
            e.preventDefault();
          }}
        />
        <div id="command-list" className="list" role="listbox">
          {groups.map((group) => (
            <div key={group.name} role="group" aria-label={group.name}>
              <h2 aria-hidden="true">{group.name}</h2>
              {group.commands.map((command) => {
                const i = at++;
                return (
                  // Two nodes may share a name, so the place in the list is part of the key.
                  <div
                    key={`${i} ${command.name}`}
                    id={`command-${i}`}
                    role="option"
                    aria-selected={i === choice}
                    onMouseDown={() => run(command)}
                  >
                    <span className="name">{command.name}</span>
                    {command.note && <span className={`note ${command.note.tone}`}>{command.note.text}</span>}
                    <span className="keycaps">
                      {keycaps(command.keys).map((key) => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
          {!found.length && <p>No command matches.</p>}
        </div>
        <footer>↑ ↓ to move · Enter to run · Esc to close</footer>
      </div>
    </div>
  );
}

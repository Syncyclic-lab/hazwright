// The Ctrl+K box: every action in the program, found by typing part of its name,
// under headings, with the keys that do the same thing. Its Keyboard shortcuts button lists the keys worth knowing.
import { useEffect, useRef, useState } from 'react';
import { find, grouped, keycaps, starting, withRecent, type Command } from './command-list';
import { Button } from '../shared/ui';
import './commands.scss';

export type { Command };

const KEY_HELP = [
  ['Enter', 'Save and move on'],
  ['Delete', 'Clear the cell'],
  ['Ctrl+Enter', 'Add cause below'],
  ['Down, then Enter', 'Reuse wording'],
  ['Ctrl+Z, Ctrl+Y', 'Undo, redo'],
  ['Ctrl+D', 'Duplicate cause'],
  ['Ctrl+E', 'Shared words: all rows or one'],
  ['Ctrl+F, Ctrl+H', 'Find, replace'],
  ['Ctrl+Shift+N', 'Quick parking lot'],
  ['Ctrl+Shift+Q', 'PSI / Parking Lot drawer'],
  ['Ctrl+Shift+A', 'AI Assistant'],
  ['Ctrl+Shift+D', 'Row spacing'],
  ['Ctrl+Shift+P', 'Freeze Room view'],
  ['Ctrl+K', 'This box'],
];

const RECENT_KEY = 'hazwright.commands.recent';

/** The names of the commands used last, kept on this computer. */
function recentNames(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((name) => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

export function Commands({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const [from] = useState(() => document.activeElement as HTMLElement | null);
  const [recent] = useState(recentNames);
  const [keysShown, setKeysShown] = useState(false);
  const typed = query.trim() !== '';
  const groups = grouped(typed ? find(commands, query) : starting(commands, recent));
  const found = groups.flatMap((group) => group.commands); // the order on screen, for the arrow keys

  useEffect(() => input.current?.focus(), []);
  // The braces matter. Newer Windows and Chrome return a Promise from scrollIntoView,
  // and React stops the whole screen if an effect returns anything but a function.
  useEffect(() => {
    document.querySelector('.commands [aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [choice]);

  // The cursor goes back where it was first: "Delete cause" needs to know which row that is.
  const close = () => {
    onClose();
    if (from?.isConnected) from.focus({ preventScroll: true });
  };
  const run = (command: Command) => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(withRecent(recent, command)));
    close();
    command.run();
  };

  let at = 0;
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="commands"
        role="dialog"
        aria-modal="true"
        aria-label="Command box"
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          close();
        }}
      >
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
            setKeysShown(false);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return; // an input method is still using the keys
            if (e.key === 'ArrowDown') setChoice(Math.max(0, Math.min(choice + 1, found.length - 1)));
            else if (e.key === 'ArrowUp') setChoice(Math.max(choice - 1, 0));
            else if (e.key === 'Enter' && found[choice]) run(found[choice]);
            else return;
            e.preventDefault();
          }}
        />
        {keysShown && (
          <dl className="keys-popover" aria-label="Keyboard shortcuts">
            {KEY_HELP.map(([keys, does]) => (
              <div key={keys}>
                <dt>{keys}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        )}
        <div id="command-list" className="list" role="listbox" hidden={keysShown}>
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
                    onMouseDown={(e) => {
                      e.preventDefault(); // or the click takes the cursor away again
                      run(command);
                    }}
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
        <footer>
          <span>{typed ? '' : 'Type to search every command, node and deviation · '}↑ ↓ to move · Enter to run · Esc to close</span>
          <Button kind="subtle" className="keys-trigger" aria-pressed={keysShown} onClick={() => setKeysShown(!keysShown)}>Keyboard shortcuts</Button>
        </footer>
      </div>
    </div>
  );
}

// What a phone needs on top of the Windows screens: buttons for the keyboard
// shortcuts, the Room view over the worksheet, and on-page questions.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { App } from '../ui/src/app/App';
import { fit } from '../ui/src/shared/fit';
import { Room } from '../ui/src/room/Room';
import { getState, setState, subscribe, type Question } from './state';

/** Presses a shortcut for the person, so the worksheet's own code does the work. */
const press = (key: string, modifiers: KeyboardEventInit) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...modifiers }));

/** A tap on a button must not take the cursor out of the box being typed in. */
const keepCursor = (event: React.MouseEvent) => event.preventDefault();

/** The boxes size themselves when typed in. This sizes them again when their width or font changes. */
function fitAll() {
  for (const box of document.querySelectorAll<HTMLElement>('.cell textarea')) fit(box);
}

function useFittedBoxes() {
  useEffect(() => {
    document.fonts.addEventListener('loadingdone', fitAll);
    window.addEventListener('resize', fitAll);
    return () => {
      document.fonts.removeEventListener('loadingdone', fitAll);
      window.removeEventListener('resize', fitAll);
    };
  }, []);
}

function Bar() {
  const [places, setPlaces] = useState(false);
  const [hint, setHint] = useState('');

  useEffect(() => {
    document.body.classList.toggle('places', places);
    // Boxes drawn while the list covered them measured nothing, so size them now.
    if (!places) return fitAll();
    // Choosing a node or deviation closes the list again.
    const close = (event: Event) =>
      (event.target as Element).closest('nav button:not(.tree-toggle, [aria-haspopup])') && setPlaces(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [places]);

  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(''), 3000);
    return () => clearTimeout(timer);
  }, [hint]);

  const button = (label: string, name: string, run: () => void) => (
    <button type="button" aria-label={name} onMouseDown={keepCursor} onClick={run}>
      {label}
    </button>
  );
  const onCause = (label: string, name: string, key: string, modifiers: KeyboardEventInit) =>
    button(label, name, () => {
      if (document.activeElement?.closest('[data-scenario]')) press(key, modifiers);
      else setHint('Tap a box inside a cause first.');
    });

  return (
    <div className="touchbar" role="toolbar" aria-label="Touch buttons">
      {button(places ? 'Close list' : 'Places', 'Nodes and deviations', () => setPlaces(!places))}
      {button('‹', 'Previous deviation', () => press('PageUp', { altKey: true }))}
      {button('›', 'Next deviation', () => press('PageDown', { altKey: true }))}
      {button('+ Cause', 'New cause', () => press('Enter', { ctrlKey: true }))}
      <span className="row-break" />
      {onCause('Copy', 'Copy cause', 'd', { ctrlKey: true })}
      {onCause('↑', 'Move cause up', 'ArrowUp', { altKey: true })}
      {onCause('↓', 'Move cause down', 'ArrowDown', { altKey: true })}
      {onCause('Delete', 'Delete cause', 'Delete', { ctrlKey: true, shiftKey: true })}
      {hint && <p role="status">{hint}</p>}
    </div>
  );
}

function Ask({ question }: { question: Question }) {
  const [value, setValue] = useState(question.value ?? '');
  return (
    <div className="overlay">
      <form
        className="ask"
        onSubmit={(event) => {
          event.preventDefault();
          question.answer(value);
        }}
      >
        <p>{question.text}</p>
        {question.value !== undefined && (
          <input aria-label={question.text} value={value} onChange={(event) => setValue(event.target.value)} />
        )}
        <button type="submit">OK</button>
        <button type="button" onClick={() => question.answer(null)}>
          Cancel
        </button>
      </form>
    </div>
  );
}

export function Phone() {
  const { roomOpen, question, kept } = useSyncExternalStore(subscribe, getState);
  useFittedBoxes();
  return (
    <div className="phone">
      <p className="banner">
        {kept ? 'Phone test version. Use made-up data.' : 'This browser is not keeping your work after you close it.'}
      </p>
      <Bar />
      <div className="screen">
        <App />
      </div>
      {roomOpen && (
        <div className="room-overlay">
          <Room />
          <button type="button" onClick={() => setState({ roomOpen: false })}>
            Back to the worksheet
          </button>
        </div>
      )}
      {question && <Ask question={question} />}
    </div>
  );
}

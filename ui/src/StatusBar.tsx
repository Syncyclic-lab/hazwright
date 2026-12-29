// The strip along the bottom of the window, as in other Windows programs: is my work
// saved, how far have we got, and is the projector window open.
import type { Density } from './density';

type Props = {
  /** `unsaved` wins over `error`: words that are not on disk matter most. */
  save: 'saved' | 'unsaved' | 'error';
  /** How far the node on screen has got, when there is one. */
  progress: string;
  /** How many LOPA sheets meet their target, when there are sheets. */
  lopa: string;
  density: Density;
  onDensity: () => void;
  roomOpen: boolean;
};

const SAVE_WORDS = {
  saved: 'Saved on this computer',
  unsaved: 'Not saved',
  error: 'Check the message above',
};

export function StatusBar({ save, progress, lopa, density, onDensity, roomOpen }: Props) {
  return (
    <footer className="statusbar">
      <span className={save === 'saved' ? 'saved' : 'saved bad'} role="status">
        {SAVE_WORDS[save]}
      </span>
      {progress && <span className="progress">{progress}</span>}
      {lopa && <span>{lopa}</span>}
      <span className={roomOpen ? 'room-state on' : 'room-state'}>Room view {roomOpen ? 'open' : 'closed'}</span>
      <button type="button" title="Change row spacing (Ctrl+Shift+D)" onClick={onDensity}>
        {density === 'compact' ? 'Compact' : 'Comfortable'} rows
      </button>
    </footer>
  );
}

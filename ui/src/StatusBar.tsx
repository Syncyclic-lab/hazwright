// The strip along the bottom of the window, as in other Windows programs: is my work
// saved, how far have we got, and is the projector window open.
import type { Density } from './density';

type Props = {
  /** `unsaved` wins over `error`: words that are not on disk matter most. */
  save: 'saved' | 'unsaved' | 'error';
  /** True when the open study is encrypted at rest with SQLCipher. */
  encrypted?: boolean;
  /** How far the node on screen has got, when there is one. */
  progress: string;
  /** How many LOPA sheets meet their target, when there are sheets. */
  lopa: string;
  /** Study quality summary text and counts, when available. */
  quality?: { label: string; tone: 'error' | 'warn' | 'ok'; onOpen: () => void };
  density: Density;
  onDensity: () => void;
  roomOpen: boolean;
  /** The projector is holding one picture, whatever the scribe does. */
  frozen: boolean;
  onFreeze: () => void;
};

const SAVE_WORDS = {
  saved: 'Saved on this computer',
  unsaved: 'Not saved',
  error: 'Check the message above',
};

export function StatusBar({
  save,
  encrypted,
  progress,
  lopa,
  quality,
  density,
  onDensity,
  roomOpen,
  frozen,
  onFreeze,
}: Props) {
  return (
    <footer className="statusbar">
      <span className={save === 'saved' ? 'saved' : 'saved bad'} role="status">
        {SAVE_WORDS[save]}
      </span>
      {encrypted && (
        <span className="encrypted-badge" title="Encrypted at rest with SQLCipher">
          Encrypted
        </span>
      )}
      {progress && <span className="progress">{progress}</span>}
      {lopa && <span>{lopa}</span>}
      {quality && (
        <button
          type="button"
          className={`quality-badge ${quality.tone}`}
          title="Open study quality checker"
          onClick={quality.onOpen}
        >
          {quality.label}
        </button>
      )}
      <span className={`room-state${roomOpen ? ' on' : ''}${frozen ? ' frozen' : ''}`}>
        Room view {frozen ? 'frozen' : roomOpen ? 'open' : 'closed'}
      </span>
      {roomOpen && (
        <button type="button" title="Freeze or release the projector (Ctrl+Shift+P)" onClick={onFreeze}>
          {frozen ? 'Unfreeze' : 'Freeze'}
        </button>
      )}
      <button type="button" title="Change row spacing (Ctrl+Shift+D)" onClick={onDensity}>
        {density === 'compact' ? 'Compact' : 'Comfortable'} rows
      </button>
    </footer>
  );
}

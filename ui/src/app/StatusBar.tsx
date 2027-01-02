// The strip along the bottom of the window, as in other Windows programs: is my work
// saved, how far have we got, and is the projector window open.
import { loadAiConfig, providerMeta } from '../connect/ai';
import { CMMS_STORAGE_KEY, loadCmmsConfig } from '../connect/cmms';
import type { Density } from '../shared/density';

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
  quality?: { label: string; tone: 'error' | 'warn' | 'ok' | 'none'; onOpen: () => void };
  density: Density;
  onDensity: () => void;
  roomOpen: boolean;
  /** The projector is holding one picture, whatever the scribe does. */
  frozen: boolean;
  onFreeze: () => void;
  sessionActive?: boolean;
  parkingCount?: number;
  psiCount?: number;
  onStartSession?: () => void;
  onEndSession?: () => void;
  onOpenWrapUp?: () => void;
  onOpenPsi?: () => void;
};

const SAVE_WORDS = {
  saved: 'Saved on this computer',
  unsaved: 'Not saved',
  error: 'Check the message above',
};

function hasRemoteIntegration(): boolean {
  const ai = loadAiConfig();
  const aiRemote = Boolean(ai.enabled && providerMeta(ai.provider).kind === 'api');
  let cmmsRemote = false;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CMMS_STORAGE_KEY) : null;
    if (raw) {
      const cmms = loadCmmsConfig();
      const ep = cmms.endpoint.trim();
      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(ep);
      const isPlaceholder = /(example\.com|your-domain\.atlassian\.net)/i.test(ep);
      cmmsRemote = Boolean(ep && !isLocal && (!isPlaceholder || cmms.username.trim() || cmms.secret.trim()));
    }
  } catch {
    /* ignore */
  }
  return aiRemote || cmmsRemote;
}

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
  sessionActive,
  parkingCount = 0,
  psiCount = 0,
  onStartSession,
  onEndSession,
  onOpenWrapUp,
  onOpenPsi,
}: Props) {
  const remoteConfigured = hasRemoteIntegration();
  return (
    <footer className="statusbar">
      <span className={save === 'saved' ? 'saved' : 'saved bad'} role="status">
        {SAVE_WORDS[save]}
      </span>
      {remoteConfigured && (
        <span
          className="remote-note"
          title="Study files remain on your drive; configured cloud AI or CMMS connectors send data only when you explicitly run them."
        >
          Local study · Cloud AI/CMMS sends data only when you run it
        </span>
      )}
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
      {/* These three stay here, in this order, whether or not a session is running. */}
      {onStartSession && (
        <button
          type="button"
          className="session-start-btn"
          title={sessionActive ? 'End the workshop session that is running' : 'Record who is present for each node the team reviews'}
          onClick={sessionActive ? onEndSession : onStartSession}
        >
          {sessionActive ? 'End session' : 'Start session'}
        </button>
      )}
      {onOpenWrapUp && (
        <button
          type="button"
          title="Today's sessions, findings and open items on one page"
          onClick={onOpenWrapUp}
        >
          Daily summary
        </button>
      )}
      {onOpenPsi && (
        <button
          type="button"
          className={psiCount > 0 ? 'has-psi' : undefined}
          title="Parking lot (Ctrl+Shift+Q)"
          onClick={onOpenPsi}
        >
          Parking lot{parkingCount > 0 ? ` (${parkingCount})` : ''}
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

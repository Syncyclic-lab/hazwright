// The start screen: carry on with a recent study, or start a new one.
import { useEffect, useState } from 'react';
import { loadAiConfig, providerMeta } from '../connect/ai';
import { api } from '../study/api';
import { CMMS_STORAGE_KEY, loadCmmsConfig } from '../connect/cmms';
import {
  addTemplate,
  CHANGED,
  fileName,
  folderOf,
  forget,
  health,
  howFar,
  recentStudies,
  removeTemplate,
  templates,
} from '../study/recent';
import { Button, Message } from '../shared/ui';
import './start.scss';

type Props = {
  /** Asks what the new study should start from. */
  onNew: () => void;
  /** A setup file of the team's own is a choice already made. */
  onUseTemplate: (path: string) => void;
  onOpen: () => void;
  onImport: () => void;
  onOpenFile: (path: string) => void;
  error: string;
  onCloseError: () => void;
};

const read = () => ({ studies: recentStudies(), setups: templates() });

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

export function Welcome({ onNew, onUseTemplate, onOpen, onImport, onOpenFile, error, onCloseError }: Props) {
  const [{ studies, setups }, setLists] = useState(read);
  const [missing, setMissing] = useState<string[]>([]);
  const [version, setVersion] = useState('');
  const [failed, setFailed] = useState('');

  useEffect(() => {
    const redraw = () => setLists(read());
    window.addEventListener(CHANGED, redraw);
    return () => window.removeEventListener(CHANGED, redraw);
  }, []);

  // Ask which files have gone, so the list can say so before anyone clicks.
  useEffect(() => {
    const paths = [...studies, ...setups].map((item) => item.path);
    api.missingFiles(paths).then(setMissing, () => {}); // without an answer, nothing is marked
  }, [studies, setups]);

  useEffect(() => void api.version().then(setVersion, () => {}), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (!event.ctrlKey || (key !== 'n' && key !== 'o') || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (key === 'n') onNew();
      else onOpen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const pickTemplate = async () => {
    try {
      setFailed('');
      const path = await api.pickSetupFile();
      if (path) addTemplate(path);
    } catch (reason) {
      setFailed(String(reason));
    }
  };

  const missingStudies = studies.filter((s) => missing.includes(s.path));
  const remoteConfigured = hasRemoteIntegration();

  return (
    <div className="start">
      <header>
        <h1>Hazwright</h1>
        <p>Drag a study file onto this window to open it</p>
      </header>
      {error && <Message kind="error" text={error} onClose={onCloseError} />}
      {failed && <Message kind="error" text={failed} onClose={() => setFailed('')} />}
      <main>
        <section className="card" aria-labelledby="recent-title">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
            <h2 id="recent-title" style={{ marginBottom: 0 }}>Recent studies</h2>
            {missingStudies.length > 0 && (
              <Button
                kind="subtle"
                title={`Remove ${missingStudies.length} missing ${missingStudies.length === 1 ? 'study' : 'studies'} from this list. Files are not deleted.`}
                onClick={() => missingStudies.forEach((s) => forget(s.path))}
              >
                Clear missing
              </Button>
            )}
          </div>
          {studies.length === 0 && <p className="empty">Studies you open on this computer are listed here.</p>}
          <ul>
            {studies.map((study, i) => {
              const badge = health(study);
              const isMissing = missing.includes(study.path);
              return (
                <li key={study.path}>
                  {/* The last study has the cursor, so Enter carries on where you left off. */}
                  <button type="button" className="study" autoFocus={i === 0} onClick={() => onOpenFile(study.path)}>
                    <span className="words">
                      <strong>{fileName(study.path)}</strong>
                      <small title={study.path}>
                        {[howFar(study), folderOf(study.path)].filter(Boolean).join(' · ')}
                      </small>
                    </span>
                    {!isMissing && study.typing && <span className="badge info">Unfinished typing</span>}
                    {isMissing ? (
                      <span className="badge quiet">Not found</span>
                    ) : (
                      badge && <span className={`badge ${badge.tone}`}>{badge.label}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="remove"
                    aria-label={`Remove ${fileName(study.path)} from this list`}
                    title="Remove from this list. The file is not deleted."
                    onClick={() => forget(study.path)}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card" aria-labelledby="new-title">
          <h2 id="new-title">Start a study</h2>
          <div className="buttons">
            <Button kind="primary" title="Ctrl+N" onClick={() => onNew()}>
              New study
            </Button>
            <Button title="Ctrl+O" onClick={onOpen}>
              Open a study
            </Button>
            <Button onClick={onImport}>
              Import an existing PHA…
            </Button>
          </div>
          <p className="hint">
            Start a full HAZOP + LOPA suite, P&amp;ID-based PHA, standalone LOPA, Checklists, Bowtie, or Methods
            (TRA / What-If / FMEA / SWIFT) — or import directly from Open-PHA, PHA-Pro, Excel, or Word.
          </p>

          <h2>Your templates</h2>
          {setups.length === 0 && (
            <p className="empty">
              Save your setup in Study setup (risk matrix, columns, node types and LOPA rules) and it is listed here.
            </p>
          )}
          <ul>
            {setups.map(({ path }) => {
              const name = fileName(path).replace(/\.hazsetup$/i, '');
              return (
                <li key={path}>
                  <span className="words">
                    <strong>{name}</strong>
                    <small title={path}>{folderOf(path)}</small>
                  </span>
                  {missing.includes(path) && <span className="badge quiet">Not found</span>}
                  <Button aria-label={`Use ${name}`} onClick={() => onUseTemplate(path)}>
                    Use
                  </Button>
                  <button
                    type="button"
                    className="remove"
                    aria-label={`Remove ${name} from this list`}
                    title="Remove from this list. The file is not deleted."
                    onClick={() => removeTemplate(path)}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
          <Button kind="subtle" className="add" onClick={pickTemplate}>
            Add a setup file…
          </Button>
        </section>
      </main>
      <footer className="statusbar">
        <span className="saved">
          {remoteConfigured
            ? 'Local study · Cloud AI/CMMS sends data only when you run it'
            : 'Works offline. Studies stay on your own drives.'}
        </span>
        {version && <span className="version">Hazwright {version}</span>}
      </footer>
    </div>
  );
}

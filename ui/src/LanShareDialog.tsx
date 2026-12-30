// Scribe control dialog for offline LAN Shared Room View & Facilitator Control Handoff (Gate 6 A18).
import { useState } from 'react';
import type { LanStatus } from './api';
import { Button, Dialog } from './ui';

type Props = {
  status: LanStatus | null;
  busy?: boolean;
  error?: string | null;
  onStart: () => void;
  onStop: () => void;
  onSetControl: (granted: boolean) => void;
  onClose: () => void;
};

export function LanShareDialog({
  status,
  busy = false,
  error,
  onStart,
  onStop,
  onSetControl,
  onClose,
}: Props) {
  const [copied, setCopied] = useState(false);
  const running = Boolean(status?.running);
  const joinUrl = status?.lanUrl || status?.localUrl || '';

  const copyJoinInfo = async () => {
    if (!joinUrl) return;
    const text = status?.pin ? `${joinUrl} (PIN: ${status.pin})` : joinUrl;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard may be restricted */
    }
  };

  return (
    <Dialog
      title="Share Room View on Local Network (LAN)"
      primaryText={
        running
          ? status?.controlGranted
            ? 'Revoke facilitator control'
            : 'Grant facilitator control'
          : 'Start hosting on LAN'
      }
      primaryDisabled={busy}
      secondaryText="Close"
      onPrimary={() => {
        if (!running) {
          onStart();
        } else {
          onSetControl(!status?.controlGranted);
        }
      }}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className="lan-share-dialog" data-testid="lan-share-dialog">
        {error && (
          <div className="lan-share-error" role="alert">
            {error}
          </div>
        )}

        {!running ? (
          <div className="lan-share-intro">
            <p>
              Host a live Room View directly from this computer over your local Wi-Fi or plant network —{' '}
              <strong>100% offline</strong>, with no cloud servers or external accounts.
            </p>
            <ul>
              <li>Facilitators and team members join from any browser using your LAN address and a 6-digit PIN.</li>
              <li>Guests start in <strong>view-only mode</strong> following the worksheet live.</li>
              <li>
                You can <strong>grant or revoke equal facilitator control</strong> at any time, with per-cell edit locks
                while this computer remains the sole authority saving the <code>.hazw</code> file.
              </li>
            </ul>
          </div>
        ) : (
          <>
            <div className="lan-status-strip">
              <span className="lan-live-pill">
                <span className="lan-dot" aria-hidden="true" />
                LAN server live
              </span>
              <span
                className={`lan-control-pill${status?.controlGranted ? ' granted' : ''}`}
                data-testid="lan-control-badge"
              >
                {status?.controlGranted ? 'Equal control active' : 'Scribe only (guests view-only)'}
              </span>
              <Button kind="danger" disabled={busy} onClick={onStop}>
                Stop hosting
              </Button>
            </div>

            <div className="lan-join-grid">
              <div className="lan-join-card">
                <span className="lan-label">LAN Join URL (same Wi-Fi / network)</span>
                <div className="lan-url-row">
                  <code className="lan-url" data-testid="lan-join-url">
                    {joinUrl}
                  </code>
                  <Button kind="subtle" onClick={() => void copyJoinInfo()}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
                {status?.localUrl && (
                  <small className="lan-local-note">
                    This PC:{' '}
                    <code data-testid="lan-local-url">{status.localUrl}</code>
                  </small>
                )}
              </div>

              <div className="lan-pin-card">
                <span className="lan-label">6-Digit Join PIN</span>
                <strong className="lan-pin" data-testid="lan-pin">
                  {status?.pin ?? '------'}
                </strong>
              </div>
            </div>

            <div className="lan-handoff-note">
              {status?.controlGranted ? (
                <p>
                  <strong>Equal control is granted.</strong> Connected facilitators can switch scenarios, change Room
                  View layouts, and edit Cause, Consequence, Safeguards, and Recommendations directly with per-cell
                  locking. Click <em>Revoke facilitator control</em> to return guests to view-only immediately.
                </p>
              ) : (
                <p>
                  Connected guests currently have <strong>view-only access</strong>. Click{' '}
                  <em>Grant facilitator control</em> below to let a remote facilitator co-drive the Room View and enter
                  edits directly into this study.
                </p>
              )}
            </div>

            <div className="lan-section" data-testid="lan-clients">
              <h4>Connected participants ({status?.clients.length ?? 0})</h4>
              {status && status.clients.length > 0 ? (
                <ul className="lan-list">
                  {status.clients.map((c) => (
                    <li key={c.clientId}>
                      <strong>{c.name}</strong>
                      <span className="lan-meta">
                        {status.controlGranted ? 'Equal control' : 'View only'}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="lan-empty">No remote participants joined yet. Share the LAN URL and PIN above.</p>
              )}
            </div>

            {status && status.locks.length > 0 && (
              <div className="lan-section" data-testid="lan-locks">
                <h4>Active cell locks ({status.locks.length})</h4>
                <ul className="lan-list">
                  {status.locks.map((l) => (
                    <li key={l.cellKey}>
                      <code>{l.cellKey}</code>
                      <span className="lan-meta">Editing: {l.name}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

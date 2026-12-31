// Scribe control dialog for offline LAN Shared Room View & Single-Facilitator Control Handoff (Tasks 4–6).
import { useState } from 'react';
import type { LanStatus } from './api';
import { Button, Dialog } from './ui';

type Props = {
  status: LanStatus | null;
  busy?: boolean;
  error?: string | null;
  onStart: () => void;
  onStop: () => void;
  onSetControl: (clientId: string | null) => void;
  onKickClient: (clientId: string) => void;
  onClose: () => void;
};

export function LanShareDialog({
  status,
  busy = false,
  error,
  onStart,
  onStop,
  onSetControl,
  onKickClient,
  onClose,
}: Props) {
  const [copied, setCopied] = useState(false);
  const running = Boolean(status?.running);
  const lanUrl = status?.lanUrl || null;
  const controller = status?.clients.find((c) => c.hasControl) ?? null;

  const copyJoinInfo = async () => {
    if (!lanUrl) return;
    const text = status?.pin ? `${lanUrl} (PIN: ${status.pin})` : lanUrl;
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
      primaryText={running ? 'Stop hosting' : 'Start hosting on LAN'}
      primaryDisabled={busy}
      secondaryText="Close"
      onPrimary={() => {
        if (!running) {
          onStart();
        } else {
          onStop();
        }
      }}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className="lan-share-dialog" data-testid="lan-share-dialog">
        <div className="lan-trust-banner" role="note">
          Use on a trusted network. Traffic is not encrypted.
        </div>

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
              <li>Guests start in <strong>view-only mode</strong> following live typing, drawings, LOPA, and checklists.</li>
              <li>
                You can <strong>give control to one specific facilitator</strong> or revoke it at any time, with per-cell
                and scribe edit locks while this computer remains the sole authority saving the <code>.hazw</code> file.
              </li>
              <li>Hosting automatically stops and clears study data whenever you close or switch studies.</li>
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
                className={`lan-control-pill${controller ? ' granted' : ''}`}
                data-testid="lan-control-badge"
              >
                {controller ? `Control: ${controller.name}` : 'Scribe only (guests view-only)'}
              </span>
              {controller && (
                <Button kind="subtle" disabled={busy} onClick={() => onSetControl(null)}>
                  Revoke control
                </Button>
              )}
            </div>

            <div className="lan-join-grid">
              <div className="lan-join-card">
                <span className="lan-label">LAN Join URL (same Wi-Fi / network)</span>
                {lanUrl ? (
                  <div className="lan-url-row">
                    <code className="lan-url" data-testid="lan-join-url">
                      {lanUrl}
                    </code>
                    <Button kind="subtle" onClick={() => void copyJoinInfo()}>
                      {copied ? 'Copied' : 'Copy'}
                    </Button>
                  </div>
                ) : (
                  <span className="lan-no-net" data-testid="lan-join-url">
                    No network found
                  </span>
                )}
                {status?.localUrl && (
                  <small className="lan-local-note">
                    This PC only:{' '}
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
              {controller ? (
                <p>
                  <strong>{controller.name} has facilitator control.</strong> Only one participant holds control at a
                  time, and cells you are editing stay locked automatically.
                </p>
              ) : (
                <p>
                  All connected guests currently have <strong>view-only access</strong>. Click <em>Give control</em>{' '}
                  beside a specific participant below to hand off Room View and cell-editing control.
                </p>
              )}
            </div>

            <div className="lan-section" data-testid="lan-clients">
              <h4>Connected participants ({status?.clients.length ?? 0})</h4>
              {status && status.clients.length > 0 ? (
                <ul className="lan-list">
                  {status.clients.map((c) => (
                    <li key={c.clientId} data-client-id={c.clientId}>
                      <div className="lan-client-info">
                        <strong>{c.name}</strong>
                        <span className="lan-meta">
                          {c.hasControl ? 'Has control' : 'View only'}
                        </span>
                      </div>
                      <div className="lan-client-actions">
                        {c.hasControl ? (
                          <Button kind="subtle" disabled={busy} onClick={() => onSetControl(null)}>
                            Revoke control
                          </Button>
                        ) : (
                          <Button kind="primary" disabled={busy} onClick={() => onSetControl(c.clientId)}>
                            Give control
                          </Button>
                        )}
                        <Button kind="danger" disabled={busy} onClick={() => onKickClient(c.clientId)}>
                          Remove
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="lan-empty">No remote participants joined yet. Share the LAN URL and PIN above.</p>
              )}
            </div>

            <div className="lan-section lan-locks-section" data-testid="lan-locks">
              <h4>Active cell locks ({status?.locks.length ?? 0})</h4>
              {status && status.locks.length > 0 ? (
                <ul className="lan-list">
                  {status.locks.map((l) => (
                    <li key={l.cellKey}>
                      <code>{l.cellKey}</code>
                      <span className="lan-meta">Being edited by {l.name}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="lan-empty lan-empty-slot">No cells currently locked.</p>
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

// The cards of Study setup, after Windows 11's Settings: a name, a line saying what
// it is for, and either a control at the side or more inside when opened.
import type { ReactNode } from 'react';

/** Cards that belong together, under one heading. */
export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card-group">
      <h2 className="group-title">{title}</h2>
      {children}
    </div>
  );
}

type CardProps = { title: string; about: string; children?: ReactNode };

/** A card with its control at the side. */
export function SettingsCard({ title, about, children }: CardProps) {
  return (
    <div className="card card-row">
      <span className="card-text">
        <strong>{title}</strong>
        <small>{about}</small>
      </span>
      <div className="card-control">{children}</div>
    </div>
  );
}

/**
 * A card that opens. Closed, `state` still says what is inside. It is the
 * browser's own <details>, so Enter and Space work without any code of ours.
 */
export function SettingsExpander({
  title,
  about,
  state,
  open,
  children,
}: CardProps & { state: string; open?: boolean }) {
  return (
    <details className="card" open={open}>
      <summary className="card-row">
        <span className="card-text">
          <strong>{title}</strong>
          <small>{about}</small>
        </span>
        <span className="card-state">{state}</span>
      </summary>
      <div className="card-body">{children}</div>
    </details>
  );
}

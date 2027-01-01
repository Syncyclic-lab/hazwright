// The few building blocks every screen shares. Their looks are in theme.scss.
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

type ButtonKind = 'primary' | 'secondary' | 'subtle' | 'danger';

/** A button. Use one `primary` per place, for the thing most likely wanted next. */
export function Button({
  kind = 'secondary',
  className,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind }) {
  const classes = `btn btn-${kind}${className ? ` ${className}` : ''}`;
  return <button type={type} className={classes} {...rest} />;
}

type DialogProps = {
  title: string;
  primaryText: string;
  secondaryText: string;
  primaryDisabled?: boolean;
  /** Put the cursor on the secondary button, for a question where a stray Enter must change nothing. */
  secondaryFirst?: boolean;
  onPrimary: () => void;
  onSecondary: () => void;
  /** Escape, or the close button. Nothing should change. */
  onClose: () => void;
  children: ReactNode;
};

/**
 * A question that must be answered before going on. It is the browser's own dialog,
 * which keeps the Tab key inside it and returns the cursor afterwards.
 * Show it by rendering it; remove it to close it.
 */
export function Dialog(props: DialogProps) {
  const box = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = box.current!;
    const from = document.activeElement as HTMLElement | null;
    dialog.showModal();
    // Otherwise the browser puts the cursor on the first button, which is Close.
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      dialog.close();
      from?.focus();
    };
  }, []);

  return (
    <dialog
      ref={box}
      className="dialog"
      aria-label={props.title}
      onCancel={(event) => {
        event.preventDefault(); // closing is our decision, not the browser's
        props.onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <header>
        <h2>{props.title}</h2>
        {/* First in the dialog, so it has the cursor: a stray Enter changes nothing. */}
        <Button kind="subtle" aria-label="Close" onClick={props.onClose}>
          ✕
        </Button>
      </header>
      <div className="dialog-body">{props.children}</div>
      <footer>
        <Button data-autofocus={props.secondaryFirst || undefined} onClick={props.onSecondary}>{props.secondaryText}</Button>
        <Button kind="primary" disabled={props.primaryDisabled} onClick={props.onPrimary}>
          {props.primaryText}
        </Button>
      </footer>
    </dialog>
  );
}

/** A line across the top of the window, which stays until it is closed. */
export function Message({ kind, text, onClose }: { kind: 'error' | 'info'; text: string; onClose: () => void }) {
  return (
    <div className={`message ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <p>{text}</p>
      <Button kind="subtle" aria-label="Close message" onClick={onClose}>
        ✕
      </Button>
    </div>
  );
}

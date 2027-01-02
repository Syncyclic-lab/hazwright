// The small dialogs that belong to the app and not to one module.
import { useState } from 'react';
import type { StudyRecord } from '../study/model';
import { Dialog } from '../shared/ui';
import { baseFileName } from './study-actions';

export type UnlockState = {
  kind: 'study' | 'baseline';
  path: string;
  pass: string;
  busy: boolean;
  error: string;
  resolve?: (val: { label: string; records: StudyRecord[] } | null) => void;
};

export function UnlockDialog({ unlock, onPass, onSubmit, onCancel }: {
  unlock: UnlockState;
  onPass: (pass: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      title={unlock.kind === 'study' ? 'Unlock study' : 'Unlock the last study'}
      primaryText={unlock.busy ? 'Unlocking…' : 'Unlock'} secondaryText="Cancel"
      primaryDisabled={!unlock.pass || unlock.busy} onPrimary={() => onSubmit()}
      onSecondary={onCancel} onClose={onCancel}
    >
      <div className="passphrase-dialog">
        <p>{unlock.kind === 'study' ? `Enter the password to unlock ${baseFileName(unlock.path)}.` : `Enter the password to read the last study, ${baseFileName(unlock.path)}.`}</p>
        <label>
          <span>Password</span>
          <input
            type="password" className="field" data-autofocus autoComplete="current-password" value={unlock.pass}
            onChange={(e) => onPass(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && unlock.pass && !unlock.busy) { e.preventDefault(); onSubmit(); } }}
          />
        </label>
        {unlock.error && <p className="passphrase-error">{unlock.error}</p>}
      </div>
    </Dialog>
  );
}

export function EncryptCopyDialog({ onSubmit, onCancel }: { onSubmit: (pass: string) => void; onCancel: () => void }) {
  const [pass, setPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const ready = Boolean(pass) && pass === confirm;
  return (
    <Dialog
      title="Save a password protected copy" primaryText="Choose file…" secondaryText="Cancel"
      primaryDisabled={!ready}
      onPrimary={() => onSubmit(pass)} onSecondary={onCancel} onClose={onCancel}
    >
      <div className="passphrase-dialog">
        <p>Saves a copy that opens only with this password, without the undo history. Keep the password safe: it cannot be recovered.</p>
        <label>
          <span>Password</span>
          <input type="password" className="field" data-autofocus autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        </label>
        <label>
          <span>Type the password again</span>
          <input
            type="password" className="field" autoComplete="new-password" value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && ready) { e.preventDefault(); onSubmit(pass); } }}
          />
        </label>
        {confirm.length > 0 && pass !== confirm && <p className="passphrase-error">The two passwords are not the same.</p>}
      </div>
    </Dialog>
  );
}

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
      title={unlock.kind === 'study' ? 'Unlock encrypted study' : 'Unlock baseline study'}
      primaryText={unlock.busy ? 'Unlocking…' : 'Unlock'} secondaryText="Cancel"
      primaryDisabled={!unlock.pass || unlock.busy} onPrimary={() => onSubmit()}
      onSecondary={onCancel} onClose={onCancel}
    >
      <div className="passphrase-dialog">
        <p>{unlock.kind === 'study' ? `Enter the passphrase to unlock ${baseFileName(unlock.path)}.` : `Enter the passphrase to read baseline study ${baseFileName(unlock.path)}.`}</p>
        <label>
          <span>Passphrase</span>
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
      title="Export encrypted copy" primaryText="Choose file…" secondaryText="Cancel"
      primaryDisabled={!ready}
      onPrimary={() => onSubmit(pass)} onSecondary={onCancel} onClose={onCancel}
    >
      <div className="passphrase-dialog">
        <p>Save a clean SQLCipher-encrypted copy of this study (without edit history). Keep the passphrase safe — it cannot be recovered.</p>
        <label>
          <span>Passphrase</span>
          <input type="password" className="field" data-autofocus autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        </label>
        <label>
          <span>Confirm passphrase</span>
          <input
            type="password" className="field" autoComplete="new-password" value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && ready) { e.preventDefault(); onSubmit(pass); } }}
          />
        </label>
        {confirm.length > 0 && pass !== confirm && <p className="passphrase-error">Passphrases do not match.</p>}
      </div>
    </Dialog>
  );
}

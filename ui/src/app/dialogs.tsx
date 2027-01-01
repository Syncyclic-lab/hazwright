// The small dialogs that belong to the app and not to one module.
import { useState } from 'react';
import { causeText, scenariosOf, type Entries, type Index, type StudyRecord } from '../study/model';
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

export type PromoteTarget = {
  recText: string;
  fallbackCause: string;
  label: string;
  nodeId: string;
  deviationId: string;
  causeId: string;
  markPromoted: (id: string) => void;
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

export function PromoteDialog({ promote, entries, index, onChange, onConfirm, onCancel }: {
  promote: PromoteTarget;
  entries: Entries;
  index: Index;
  onChange: (next: PromoteTarget) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const promoteDevs = index.childrenOf(promote.nodeId);
  const promoteScenarios = promote.deviationId ? scenariosOf(index, promote.deviationId) : [];
  return (
    <Dialog
      title="Promote to recommendation"
      primaryText="Promote"
      secondaryText="Cancel"
      primaryDisabled={!promote.deviationId}
      onPrimary={onConfirm}
      onSecondary={onCancel}
      onClose={onCancel}
    >
      <div className="passphrase-dialog">
        <p>Choose which node, deviation, and cause should receive this recommendation:</p>
        <label>
          <span>Recommendation</span>
          <input
            type="text"
            className="field"
            value={promote.recText}
            onChange={(e) => onChange({ ...promote, recText: e.target.value })}
          />
        </label>
        <label>
          <span>Node</span>
          <select
            className="field"
            value={promote.nodeId}
            onChange={(e) => {
              const nextNodeId = e.target.value;
              const nextDevs = index.childrenOf(nextNodeId);
              const nextDevId = nextDevs[0]?.id ?? '';
              const nextScenarios = nextDevId ? scenariosOf(index, nextDevId) : [];
              onChange({ ...promote, nodeId: nextNodeId, deviationId: nextDevId, causeId: nextScenarios[0]?.id ?? '__new__' });
            }}
          >
            {index.nodes.map((n, i) => (
              <option key={n.id} value={n.id}>{n.text || `Node ${i + 1}`}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Deviation</span>
          <select
            className="field"
            value={promote.deviationId}
            onChange={(e) => {
              const nextDevId = e.target.value;
              const nextScenarios = nextDevId ? scenariosOf(index, nextDevId) : [];
              onChange({ ...promote, deviationId: nextDevId, causeId: nextScenarios[0]?.id ?? '__new__' });
            }}
          >
            {promoteDevs.map((d) => (
              <option key={d.id} value={d.id}>{d.text || 'Unnamed deviation'}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Cause</span>
          <select
            className="field"
            data-autofocus
            value={promote.causeId}
            onChange={(e) => onChange({ ...promote, causeId: e.target.value })}
          >
            {promoteScenarios.map((s, i) => {
              const cText = causeText(entries, s);
              const label = s.detail.trim() ? `${cText || '(Blank cause)'} → ${s.detail.trim()}` : cText || '(Blank cause)';
              return <option key={s.id} value={s.id}>{`${i + 1}. ${label}`}</option>;
            })}
            <option value="__new__">{`+ Create new cause (“${promote.fallbackCause}”)`}</option>
          </select>
        </label>
      </div>
    </Dialog>
  );
}

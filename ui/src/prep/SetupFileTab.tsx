// Saving a study's setup to a file, and loading it into another study.
// It moves every part of the setup, and none of the study's words.
import { useState } from 'react';
import { api } from '../study/api';
import { matrixOf } from '../study/risk';
import { SettingsCard, SettingsGroup } from '../shared/SettingsCard';
import { Button, Dialog } from '../shared/ui';
import { replacesMatrix } from './MatrixEditor';
import type { SetupProps } from './Setup';

export function SetupFileTab({ entries, send, files }: SetupProps) {
  const [said, setSaid] = useState('');
  const [asking, setAsking] = useState(false);

  const save = async () => {
    try {
      const path = await api.pickNewSetupFile();
      if (!path) return;
      await api.saveSetup(path);
      setSaid(`Setup saved to ${path}.`);
    } catch (reason) {
      setSaid(String(reason));
    }
  };

  const load = async () => {
    try {
      const path = await api.pickSetupFile();
      if (!path) return;
      setSaid('');
      send({ do: 'useSetup', json: await api.readSetup(path) });
    } catch (reason) {
      setSaid(String(reason));
    }
  };

  return (
    <div className="setup-file">
      <SettingsGroup title="Setup file (.hazsetup)">
        <SettingsCard title="Save this setup" about="Keep your matrix, columns and node types for the next study.">
          <Button kind="primary" onClick={save}>
            Save setup to a file
          </Button>
        </SettingsCard>
        <SettingsCard
          title="Use a saved setup"
          about="Replaces this study’s setup. Words typed under a column that the file does not have are removed. Undo brings everything back."
        >
          <Button onClick={load}>Load setup from a file</Button>
        </SettingsCard>
      </SettingsGroup>
      <p role="status">{said}</p>
      <SettingsGroup title="Risk matrix only (.hazmatrix)">
        <SettingsCard title="Save the risk matrix" about="Carry this matrix to another study, without the rest of the setup.">
          <Button onClick={files.saveMatrix}>Save matrix to a file</Button>
        </SettingsCard>
        <SettingsCard
          title="Use a saved risk matrix"
          about={
            matrixOf(entries).locked
              ? 'The matrix is locked. Unlock it on the Risk matrix tab first.'
              : 'Replaces the levels, ranks and grid of this study. You are asked first.'
          }
        >
          <Button disabled={matrixOf(entries).locked} onClick={() => setAsking(true)}>
            Load matrix from a file
          </Button>
        </SettingsCard>
      </SettingsGroup>
      {asking && (
        <Dialog
          title="Load a matrix from a file?"
          primaryText="Choose a file"
          secondaryText="Cancel"
          secondaryFirst
          onClose={() => setAsking(false)}
          onSecondary={() => setAsking(false)}
          onPrimary={() => {
            files.loadMatrix();
            setAsking(false);
          }}
        >
          <p>{replacesMatrix(entries)}</p>
        </Dialog>
      )}
    </div>
  );
}

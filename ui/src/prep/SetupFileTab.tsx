// Saving a study's setup to a file, and loading it into another study.
// It moves every part of the setup, and none of the study's words.
import { useState } from 'react';
import { api, type Action } from '../study/api';
import { SettingsCard, SettingsGroup } from '../shared/SettingsCard';
import { Button } from '../shared/ui';

export function SetupFileTab({ send }: { send: (action: Action) => void }) {
  const [said, setSaid] = useState('');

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
    </div>
  );
}

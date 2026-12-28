// Saving a study's setup to a file, and loading it into another study.
// It moves every part of the setup, and none of the study's words.
import { Button } from '@carbon/react';
import { useState } from 'react';
import { api, type Action } from './api';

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
      <p>
        Set up your risk matrix, columns and node types once, save them to a file, and load that file into each new
        study.
      </p>
      <p>
        Loading replaces this study’s setup. Words typed under a column that the file does not have are removed. Undo
        brings everything back.
      </p>
      <div className="row">
        <Button size="sm" onClick={save}>
          Save setup to a file
        </Button>
        <Button size="sm" kind="tertiary" onClick={load}>
          Load setup from a file
        </Button>
      </div>
      <p role="status">{said}</p>
    </div>
  );
}

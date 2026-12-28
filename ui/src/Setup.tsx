// "Study setup": every choice a team can make about a study, in one place,
// opened from the header. Each part of the program adds one tab.
import { useState } from 'react';
import type { Action } from './api';
import { MatrixEditor } from './MatrixEditor';
import type { Entries } from './model';

/** What every tab is given. It reads settings from `entries` and changes them with `send`. */
export type SetupProps = {
  entries: Entries;
  send: (action: Action) => void;
  files: { saveMatrix: () => void; loadMatrix: () => void };
};

export const TABS: { id: string; name: string; Tab: (props: SetupProps) => React.ReactNode }[] = [
  { id: 'matrix', name: 'Risk matrix', Tab: MatrixEditor },
];

export function Setup(props: SetupProps) {
  const [open, setOpen] = useState(TABS[0]!.id);
  const { Tab } = TABS.find((t) => t.id === open) ?? TABS[0]!;
  return (
    <div className="body">
      <nav aria-label="Study setup">
        <h2>Study setup</h2>
        {TABS.map((tab) => (
          <button key={tab.id} aria-current={tab.id === open || undefined} onClick={() => setOpen(tab.id)}>
            {tab.name}
          </button>
        ))}
      </nav>
      <main>
        <Tab {...props} />
      </main>
    </div>
  );
}

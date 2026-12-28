// "Study setup": every choice a team can make about a study, in one place,
// opened from the header. Each part of the program adds one tab.
import { useState } from 'react';
import type { Action } from './api';
import { HazopTab } from './HazopTab';
import { lopaTab } from './LopaSetup';
import { MatrixEditor } from './MatrixEditor';
import type { Entries } from './model';
import { SetupFileTab } from './SetupFileTab';

/** What every tab is given. It reads settings from `entries` and changes them with `send`. */
export type SetupProps = {
  entries: Entries;
  send: (action: Action) => void;
  files: { saveMatrix: () => void; loadMatrix: () => void };
};

export const TABS: { id: string; name: string; Tab: (props: SetupProps) => React.ReactNode }[] = [
  { id: 'matrix', name: 'Risk matrix', Tab: MatrixEditor },
  { id: 'hazop', name: 'HAZOP', Tab: HazopTab },
  lopaTab,
  { id: 'file', name: 'Save or load', Tab: SetupFileTab },
];

export function Setup({ first = TABS[0]!.id, ...props }: SetupProps & { first?: string }) {
  const [open, setOpen] = useState(first);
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

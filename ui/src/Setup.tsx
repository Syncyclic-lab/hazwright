// "Study setup": every choice a team can make about a study, in one place,
// opened from the header. Each part of the program adds one tab.
import { useEffect, useState } from 'react';
import type { Action } from './api';
import { HazopTab } from './HazopTab';
import { lopaTab } from './LopaSetup';
import { MatrixEditor } from './MatrixEditor';
import type { Entries } from './model';
import { SetupFileTab } from './SetupFileTab';
import { Button } from './ui';
import './setup.scss';

/** What every tab is given. It reads settings from `entries` and changes them with `send`. */
export type SetupProps = {
  entries: Entries;
  send: (action: Action) => void;
  files: { saveMatrix: () => void; loadMatrix: () => void };
};

type Tab = { id: string; name: string; about: string; Tab: (props: SetupProps) => React.ReactNode };

export const TABS: Tab[] = [
  {
    id: 'matrix',
    name: 'Risk matrix',
    about: 'Make it match your company’s criteria. It belongs to this study.',
    Tab: MatrixEditor,
  },
  { id: 'hazop', name: 'HAZOP', about: 'Build your own version of the worksheet.', Tab: HazopTab },
  lopaTab,
  { id: 'file', name: 'Save or load', about: 'Set up once, then use it in every new study.', Tab: SetupFileTab },
];

type Props = SetupProps & {
  first?: string;
  /** What Undo would take back, or null when there is nothing. */
  undo: string | null;
  onUndo: () => void;
};

export function Setup({ first = TABS[0]!.id, undo, onUndo, ...props }: Props) {
  const [open, setOpen] = useState(first);
  useEffect(() => {
    if (first) setOpen(first);
  }, [first]);
  const { Tab, name, about, id } = TABS.find((t) => t.id === open) ?? TABS[0]!;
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
      <main className="setup-page">
        <header className="setup-head">
          <div>
            <h1>{name}</h1>
            <p>{about} Changes are saved as you make them.</p>
          </div>
          <Button disabled={!undo} onClick={onUndo}>
            {undo ? `Undo: ${undo}` : 'Nothing to undo'}
          </Button>
        </header>
        {/* The key gives each tab its own cards, so one tab's open card does not open another's. */}
        <Tab key={id} {...props} />
      </main>
    </div>
  );
}

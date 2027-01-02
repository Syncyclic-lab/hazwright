// "Study setup": every choice a team can make about a study, in one place,
// opened from the header. Each part of the program adds one tab.
import { useEffect, useRef, useState } from 'react';
import type { Action } from '../study/api';
import { AppearanceTab } from './AppearanceTab';
import { HazopTab } from './HazopTab';
import { lopaTab } from './LopaSetup';
import { MatrixEditor } from './MatrixEditor';
import type { Entries, Patch } from '../study/model';
import { PrepWorkTab } from './PrepWorkTab';
import { SetupFileTab } from './SetupFileTab';
import './setup.scss';

/** What every tab is given. It reads settings from `entries` and changes them with `send`. */
export type SetupProps = {
  entries: Entries;
  send: (action: Action, after?: (patch: Patch) => void) => void;
  /** For a part saved as one record: builds the action from the study as it is when its turn comes. */
  change: (build: (latest: Entries) => Action | null) => void;
  files: { saveMatrix: () => void; loadMatrix: () => void };
  onOpenPidStudio?: () => void;
  /** Opens another tab of Study setup, by its id. */
  onTab?: (id: string) => void;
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
  {
    id: 'appearance',
    name: 'Look & feel',
    about: 'Customize worksheet typography, row spacing, colors, grid lines, and badge styling live.',
    Tab: AppearanceTab,
  },
  {
    id: 'prep',
    name: 'Prep work',
    about: 'Pre-PHA preparation: scope, bulk nodes & design intent, P&IDs, PSI checklist, prior PHA items, and team readiness.',
    Tab: PrepWorkTab,
  },
  { id: 'file', name: 'Save or load', about: 'Set up once, then use it in every new study.', Tab: SetupFileTab },
];

type Props = SetupProps & {
  first?: string;
  /** Kept optional for compatibility; Undo lives in the top header bar. */
  undo?: string | null;
  onUndo?: () => void;
};

export function Setup({ first = TABS[0]!.id, undo: _undo, onUndo: _onUndo, ...props }: Props) {
  const [open, setOpen] = useState(first);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (first) setOpen(first);
  }, [first]);
  const { Tab, name, about, id } = TABS.find((t) => t.id === open) ?? TABS[0]!;
  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [id]);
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
      <main ref={mainRef} className="setup-page">
        <header className="setup-head">
          <div>
            <h1>{name}</h1>
            <p>{about} Changes are saved as you make them.</p>
          </div>
        </header>
        {/* The key gives each tab its own cards, so one tab's open card does not open another's. */}
        <Tab key={id} {...props} onTab={setOpen} />
      </main>
    </div>
  );
}

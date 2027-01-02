// Every screen the app can show, the one name it goes by, and where it is listed.
import type { ModuleKey } from '../prep/projects';
import type { StudyMode } from '../study/study-mode';
import type { RegisterTab } from '../worksheets/registers';

export type View =
  | 'prep' | 'projects' | 'hazop' | 'lopa' | 'pid' | 'checklists' | 'bowtie' | 'methodologies'
  | 'registers' | 'revalidation' | 'cmms' | 'quality' | 'signoff' | 'report' | 'setup';

export type Place = {
  view: View;
  /** The name on its button, in the Tools menu and in the Ctrl+K box. */
  name: string;
  /** Switched off in Project, its button in the bar goes too. */
  module?: ModuleKey;
  registersTab?: RegisterTab;
  keys?: string;
  /** Other words people type for it in the Ctrl+K box. */
  words?: string;
};

/** The buttons across the top, in the order of the work. Study setup comes after them. */
export const BAR_PLACES: Place[] = [
  { view: 'prep', name: 'Prep', words: 'preparation prep work team list people roster facilitator scribe scope psi readiness prior incidents' },
  { view: 'hazop', name: 'HAZOP', module: 'hazop', words: 'worksheet nodes deviations causes' },
  { view: 'lopa', name: 'LOPA', module: 'lopa', keys: 'Ctrl+L', words: 'sheets layers of protection ipl sil pfd' },
  { view: 'pid', name: 'P&ID', module: 'pid', words: 'drawings pdf markup highlight nodes pins bookmarks studio' },
  { view: 'checklists', name: 'Checklists', module: 'checklists', words: 'osha human factors facility siting compliance builder' },
  {
    view: 'registers', name: 'Recommendations', module: 'registers', registersTab: 'recommendations',
    words: 'registers actions owner due date target status safeguards ipl high risk scenarios',
  },
  { view: 'quality', name: 'Quality', module: 'quality', words: 'audit completeness missing gaps issues checks review' },
  {
    view: 'report', name: 'Report',
    words: 'print printing pdf export word excel html template logo letterhead cover signature appendix appendices attachments',
  },
];

/** The screens used now and then, under the Tools button. */
export const TOOL_PLACES: Place[] = [
  { view: 'bowtie', name: 'Bowtie', words: 'barriers threats top event consequences degradation svg' },
  {
    view: 'methodologies', name: 'Methods',
    words: 'risk assessments tra jsa what-if fmea failure mode rpn swift dust hazard analysis dha custom methodology',
  },
  { view: 'signoff', name: 'Sign-off', words: 'approve approval approver signature decision governance' },
  { view: 'revalidation', name: 'Revalidation', words: '5-year diff compare last study baseline change log moc management of change' },
  { view: 'cmms', name: 'CMMS', words: 'sap pm maximo jira webhook work order notification action sync' },
  { view: 'projects', name: 'Project', words: 'projects hub modules study mode linked files client site facility' },
  {
    view: 'registers', name: 'Safety critical equipment', registersTab: 'sce',
    words: 'sce register tags ipl independence pfd rrf',
  },
];

export function primaryViewForMode(mode: StudyMode): View {
  if (mode === 'lopa-only') return 'lopa';
  if (mode === 'pid-pha') return 'pid';
  if (mode === 'checklists-only') return 'checklists';
  if (mode === 'bowtie-only') return 'bowtie';
  if (mode === 'whatif-checklist' || mode === 'dha' || mode === 'risk-assessment') return 'methodologies';
  return 'hazop';
}

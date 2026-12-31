// Every screen the app can show, and where each one is listed.
import type { ModuleKey } from '../prep/projects';
import type { StudyMode } from '../study/study-mode';
import type { RegisterTab } from '../worksheets/registers';

export type View =
  | 'projects' | 'hazop' | 'lopa' | 'pid' | 'checklists' | 'bowtie' | 'methodologies'
  | 'registers' | 'revalidation' | 'cmms' | 'quality' | 'report' | 'setup';

export const GO_TO_SPECS: { view: View; name: string; keys?: string; keywords?: string; registersTab?: RegisterTab }[] = [
  { view: 'projects', name: 'Go to Project', keywords: 'hub modules study mode files' },
  { view: 'hazop', name: 'Go to HAZOP' },
  { view: 'lopa', name: 'Go to LOPA', keys: 'Ctrl+L' },
  { view: 'pid', name: 'Go to P&ID Studio', keywords: 'pid drawings pdf markup nodes pins bookmarks' },
  { view: 'checklists', name: 'Go to Checklists', keywords: 'osha human factors facility siting compliance builder' },
  { view: 'bowtie', name: 'Go to Bowtie', keywords: 'barriers threats top event consequences degradation svg' },
  { view: 'methodologies', name: 'Go to Risk Assessments', keywords: 'tra jsa what-if fmea rpn swift custom methodology' },
  { view: 'registers', name: 'Go to Registers', keywords: 'recommendations safeguards ipl high risk scenarios', registersTab: 'recommendations' },
  { view: 'registers', name: 'Go to SCE Register', keywords: 'safety critical equipment tags ipl independence pfd rrf', registersTab: 'sce' },
  { view: 'revalidation', name: 'Go to Revalidation & MOC', keywords: '5-year diff baseline change log moc attachments appendices' },
  { view: 'cmms', name: 'Go to CMMS / Action Sync', keywords: 'sap pm maximo jira webhook work order notification actions sync' },
  { view: 'quality', name: 'Go to Quality', keywords: 'audit completeness issues checks review' },
  { view: 'report', name: 'Go to Report', keywords: 'pdf export print word excel template' },
];

export const HEADER_MODULES: { key?: ModuleKey; view: View; label: string }[] = [
  { key: 'hazop', view: 'hazop', label: 'HAZOP' },
  { key: 'lopa', view: 'lopa', label: 'LOPA' },
  { key: 'pid', view: 'pid', label: 'P&ID' },
  { key: 'checklists', view: 'checklists', label: 'Checklists' },
  { view: 'report', label: 'Report' },
];

export const TOOL_ITEMS: { view: View; label: string; shortLabel: string; registersTab?: RegisterTab }[] = [
  { view: 'bowtie', label: 'Bowtie', shortLabel: 'Bowtie' },
  { view: 'methodologies', label: 'Methods', shortLabel: 'Methods' },
  { view: 'registers', label: 'Registers & SCE', shortLabel: 'Registers', registersTab: 'recommendations' },
  { view: 'revalidation', label: 'Revalidation & MOC', shortLabel: 'Revalidation' },
  { view: 'cmms', label: 'CMMS / Action Sync', shortLabel: 'CMMS' },
  { view: 'quality', label: 'Quality', shortLabel: 'Quality' },
  { view: 'projects', label: 'Project', shortLabel: 'Project' },
];

export function primaryViewForMode(mode: StudyMode): View {
  if (mode === 'lopa-only') return 'lopa';
  if (mode === 'pid-pha') return 'pid';
  if (mode === 'checklists-only') return 'checklists';
  if (mode === 'bowtie-only') return 'bowtie';
  if (mode === 'whatif-checklist' || mode === 'dha' || mode === 'risk-assessment') return 'methodologies';
  return 'hazop';
}

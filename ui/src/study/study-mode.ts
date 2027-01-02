// The kinds of study, and which parts of the program each one shows.
export type StudyMode = 'hazop-lopa' | 'hazop-only' | 'lopa-only' | 'pid-pha' | 'checklists-only' | 'bowtie-only' | 'risk-assessment' | 'whatif-checklist' | 'dha';
/** What a risk assessment study can start with. The other kinds of study have one method of their own. */
export type FirstMethod = 'tra' | 'what-if' | 'fmea' | 'swift' | 'custom';
export type AppModule = 'hazop' | 'lopa' | 'pid' | 'bowtie' | 'methodologies' | 'registers' | 'quality' | 'governance' | 'report' | 'setup';
export type StudyModeInfo = { id: StudyMode; label: string; shortLabel: string; description: string; defaultView: AppModule };

const sm = (id: StudyMode, label: string, shortLabel: string, defaultView: AppModule, description: string): StudyModeInfo => ({ id, label, shortLabel, description, defaultView });
export const STUDY_MODES: StudyModeInfo[] = [
  sm('hazop-lopa', 'HAZOP + LOPA', 'HAZOP + LOPA', 'hazop', 'Full process hazard analysis with HAZOP worksheets, LOPA sheets, P&IDs, Bow-Tie, and risk assessments.'),
  sm('hazop-only', 'HAZOP Only', 'HAZOP', 'hazop', 'Focused HAZOP workshop without LOPA or the other methods.'),
  sm('lopa-only', 'LOPA Only', 'LOPA', 'lopa', 'Standalone Layer of Protection Analysis; opens directly to LOPA sheets and hides HAZOP.'),
  sm('pid-pha', 'P&ID-Led PHA', 'P&ID PHA', 'pid', 'Start from P&ID drawings and node markup with full HAZOP, LOPA, and risk tools.'),
  sm('checklists-only', 'Checklists Only', 'Checklists', 'governance', 'Compliance and safety checklist reviews (e.g., OSHA 1910.119(e)) without HAZOP or LOPA.'),
  sm('bowtie-only', 'Bow-Tie Only', 'Bow-Tie', 'bowtie', 'Bowtie diagrams of threats, barriers and consequences, without HAZOP or LOPA worksheets.'),
  sm('risk-assessment', 'Risk Assessment (Non-HAZOP)', 'Risk Assessment', 'methodologies', 'TRA / JSA, What-If, FMEA, SWIFT, or custom risk assessment methods without HAZOP or LOPA.'),
  sm('whatif-checklist', 'What-If / Checklist', 'What-If / Checklist', 'methodologies', 'Combined What-If brainstorming and structured safety checklist analysis with risk ranking and recommendations.'),
  sm('dha', 'Dust Hazard Analysis (DHA — NFPA 652/660)', 'DHA (NFPA 652/660)', 'methodologies', 'NFPA 652 / NFPA 660 combustible dust hazard analysis covering the dust explosion pentagon, ignition controls, venting, isolation, and housekeeping.'),
];

export type EnabledModules = {
  mode: StudyMode; defaultView: AppModule; views: AppModule[];
  hazop: boolean; lopa: boolean; pid: boolean; bowtie: boolean; methodologies: boolean;
  checklists: boolean; registers: boolean; quality: boolean; governance: boolean; report: boolean; setup: boolean;
};

const ORDER: AppModule[] = ['hazop', 'lopa', 'pid', 'bowtie', 'methodologies', 'registers', 'quality', 'governance', 'report', 'setup'];
type FKey = keyof Omit<EnabledModules, 'mode' | 'defaultView' | 'views'>;
const FULL: FKey[] = ['hazop', 'lopa', 'pid', 'bowtie', 'methodologies', 'checklists', 'quality'];
const SPECS: Record<StudyMode, [AppModule, FKey[]]> = {
  'hazop-lopa': ['hazop', FULL], 'hazop-only': ['hazop', ['hazop', 'pid', 'bowtie', 'checklists', 'quality']],
  'lopa-only': ['lopa', ['lopa']], 'pid-pha': ['pid', FULL], 'checklists-only': ['governance', ['checklists']],
  'bowtie-only': ['bowtie', ['bowtie']], 'risk-assessment': ['methodologies', ['methodologies']],
  'whatif-checklist': ['methodologies', ['methodologies', 'checklists']], dha: ['methodologies', ['methodologies', 'checklists', 'pid']],
};

export function enabledModules(mode: StudyMode = 'hazop-lopa'): EnabledModules {
  const m: StudyMode = mode in SPECS ? mode : 'hazop-lopa', [defaultView, ex] = SPECS[m];
  const f = { mode: m, hazop: false, lopa: false, pid: false, bowtie: false, methodologies: false, checklists: false, registers: true, quality: false, governance: true, report: true, setup: true };
  for (const k of ex) f[k] = true;
  return { ...f, defaultView, views: ORDER.filter((v) => f[v]) };
}
export const isModuleEnabled = (mode: StudyMode, mod: AppModule): boolean => enabledModules(mode)[mod];

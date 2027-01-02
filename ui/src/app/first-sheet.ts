// The first sheet of a new study that has no HAZOP, so that it opens ready to type in.
// Loaded only when such a study is created.
import type { Action } from '../study/api';
import type { FirstMethod, StudyMode } from '../study/study-mode';
import { createBlankDiagram } from '../worksheets/bowtie';
import { createCustomSchema, newAssessmentFromSchema, newAssessmentFromStandard, type RiskAssessment } from '../worksheets/methodologies';
import type { JumpTarget } from '../worksheets/search';

export type FirstSheet = { action: Action; /** Where the cursor goes. */ open?: JumpTarget };

const save = (section: 'methodologies' | 'bowties', data: object): Action => ({ do: 'setSection', section, json: JSON.stringify(data) });

function assessmentFor(mode: StudyMode, method: FirstMethod): RiskAssessment | null {
  if (mode === 'dha' || mode === 'whatif-checklist') return newAssessmentFromStandard(mode);
  if (mode !== 'risk-assessment') return null;
  return method === 'custom' ? newAssessmentFromSchema(createCustomSchema()) : newAssessmentFromStandard(method);
}

export function firstSheet(mode: StudyMode, method: FirstMethod = 'tra'): FirstSheet | null {
  if (mode === 'bowtie-only') return { action: save('bowties', { diagrams: [createBlankDiagram('Bowtie 1')] }) };
  const sheet = assessmentFor(mode, method);
  if (!sheet) return null;
  const group = sheet.groups[0]!, row = group.rows[0]!;
  // Some methods start with example rows, where no box is empty.
  const boxes = sheet.schema.columns.filter((c) => c.type === 'text'), first = boxes.find((c) => !row.cells[c.id]) ?? boxes[0];
  return {
    action: save('methodologies', { assessments: [sheet] }),
    open: { view: 'methodologies', assessmentId: sheet.id, groupId: group.id, ...(first ? { cell: `${row.id}:${first.id}` } : {}) },
  };
}

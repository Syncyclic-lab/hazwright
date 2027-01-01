// Puts one accepted AI suggestion into the study, in the module it belongs to.
// It answers with the sentence to show the user.
import type { Action, ScenarioItemInput } from '../study/api';
import type { AiSuggestion } from '../connect/ai';
import { newId } from '../study/columns';
import { governanceOf } from '../study/governance';
import { KEY as LOPA_KEY, summarize } from '../study/lopa';
import { buildIndex, created, type Entries, type Entry, type Patch } from '../study/model';
import { addParkingLotItem, serializeSessionLog, sessionsOf } from '../study/session-log';
import { withSessionStamp } from './study-actions';

type Where = {
  latest: () => Entries;
  apply: (action: Action) => Promise<Patch>;
  node?: Entry;
  deviation?: Entry;
  sheetId: string;
  title: string;
  openDeviation: (id: string) => void;
};

export async function applyAiSuggestion(suggestion: AiSuggestion, where: Where): Promise<string> {
  const { latest, apply, node, deviation, sheetId, title: studyTitle, openDeviation } = where;
  const curEntries = latest(), curIndex = buildIndex(curEntries), f = suggestion.fields;
  if (suggestion.kind === 'hazop-scenario') {
    const targetDev = deviation ?? (node ? curIndex.childrenOf(node.id)[0] : undefined);
    if (!targetDev) return 'Open or add a node with a deviation to apply HAZOP suggestions.';
    const split = (raw?: string) => (raw ? raw.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean) : []);
    const items: ScenarioItemInput[] = [
      ...split(f.safeguards).map((text) => ({ kind: 'safeguard' as const, text })),
      ...split(f.recommendations).map((text) => ({ kind: 'recommendation' as const, text })),
    ];
    const addAction: Action = {
      do: 'addScenario',
      deviation: targetDev.id,
      after: null,
      cause: f.cause || suggestion.title || suggestion.body,
      ...(f.consequence ? { consequence: f.consequence } : {}),
      ...(items.length ? { items } : {}),
    };
    const batched = withSessionStamp(curEntries, { do: 'batch', label: 'apply AI HAZOP suggestion', actions: [addAction] });
    await apply(batched);
    return `Added AI-suggested scenario to “${targetDev.text || 'Deviation'}”.`;
  }

  if (suggestion.kind === 'lopa-layer') {
    const curSheets = summarize(curEntries, curIndex);
    const activeSheet = curSheets.find((s) => s.sheet.id === sheetId)?.sheet ?? curSheets[0]?.sheet;
    if (!activeSheet) return 'Create or open a LOPA sheet before applying a LOPA layer suggestion.';
    const role = (f.role || '').toLowerCase(), name = f.name || suggestion.title, val = f.value || '';
    if (role === 'initiating_event' || role === 'initiating-event') {
      await apply({ do: 'setValues', id: activeSheet.id, values: { [LOPA_KEY.event]: name, ...(val ? { [LOPA_KEY.frequency]: val } : {}) } });
      return `Updated LOPA initiating event “${name}”.`;
    }
    const kind = role.includes('modifier') ? 'modifier' : 'layer';
    await apply({ do: 'addLopaRow', lopa: activeSheet.id, kind, name, values: val ? { [kind === 'layer' ? LOPA_KEY.pfd : LOPA_KEY.chance]: val } : {} });
    return `Added AI-suggested ${kind} “${name}” to LOPA sheet.`;
  }

  if (suggestion.kind === 'checklist-item') {
    const clMod = await import('../checklists/checklists');
    const latestEntries = latest();
    const stored = clMod.checklistsOf(latestEntries);
    const cur = stored.checklists.length ? stored : clMod.migrateFromGovernance(governanceOf(latestEntries).checklists);
    const target = cur.checklists[0] ?? clMod.createChecklistFromTemplate('blank', { title: 'AI Suggested Checklist' });
    const base = cur.checklists.length ? cur : clMod.applyChecklistEdit(cur, { change: 'addChecklist', checklist: target });
    const question = clMod.newChecklistQuestion({
      section: f.category || f.section || target.sections[0] || 'General',
      prompt: f.question || f.prompt || suggestion.title || suggestion.body,
      notes: f.reference || f.rationale || '',
    });
    await apply({ do: 'setSection', section: 'checklists', json: JSON.stringify(clMod.applyChecklistEdit(base, { change: 'addQuestion', checklistId: target.id, question })) });
    return `Added AI-suggested question to checklist “${target.title}”.`;
  }

  if (suggestion.kind === 'bowtie-element') {
    const bt = await import('../worksheets/bowtie');
    const latestEntries = latest();
    let data = bt.bowtiesOf(latestEntries), diag = data.diagrams[0];
    if (!diag) { diag = bt.createBlankDiagram(studyTitle || 'Bowtie'); data = { diagrams: [diag] }; }
    const side = (f.side || f.kind || f.type || '').toLowerCase(), label = f.title || suggestion.title || suggestion.body;
    let next = data;
    if (side.includes('consequence')) {
      next = bt.applyBowtieEdit(data, { change: 'addConsequence', diagramId: diag.id, consequence: { title: label } });
    } else if (side.includes('mitigat') || side.includes('prevent') || side.includes('barrier')) {
      const isMit = side.includes('mitigat');
      let branchId: string | undefined = isMit ? diag.consequences[0]?.id : diag.threats[0]?.id;
      if (!branchId) {
        next = bt.applyBowtieEdit(next, isMit ? { change: 'addConsequence', diagramId: diag.id, consequence: { title: 'Primary Consequence' } } : { change: 'addThreat', diagramId: diag.id, threat: { title: 'Primary Threat' } });
        const updated = next.diagrams.find((d) => d.id === diag!.id);
        branchId = isMit ? updated?.consequences[0]?.id : updated?.threats[0]?.id;
      }
      if (branchId) next = bt.applyBowtieEdit(next, { change: 'addBarrier', diagramId: diag.id, side: isMit ? 'mitigative' : 'preventive', branchId, barrier: { title: label, barrierType: bt.inferBarrierType(label) } });
    } else next = bt.applyBowtieEdit(data, { change: 'addThreat', diagramId: diag.id, threat: { title: label } });
    await apply({ do: 'setSection', section: 'bowties', json: JSON.stringify(next) });
    return `Added AI-suggested element to bowtie “${diag.name}”.`;
  }

  const category = (f.category || '').toLowerCase(), isPrep = suggestion.kind === 'pha-prep-item';
  if (isPrep && category === 'deviation' && node) {
    const devName = (f.title || suggestion.title.replace(/^\[[^\]]+\]\s*/, '') || 'New deviation').trim();
    const added = created(await apply(withSessionStamp(curEntries, { do: 'addDeviation', node: node.id, name: devName })), 'deviation');
    if (added) openDeviation(added.id);
    return `Added AI-suggested deviation “${devName}” to “${node.text || 'Unnamed node'}”.`;
  }

  const curSessions = sessionsOf(curEntries);
  const title = (isPrep ? f.title || suggestion.title || suggestion.body : suggestion.title || suggestion.body).trim() || 'AI follow-up';
  const detail = (isPrep ? (f.title ? suggestion.body : '') : suggestion.title ? suggestion.body : '').trim();
  const nextSessions = addParkingLotItem(curSessions, {
    id: newId(),
    category: isPrep ? (category === 'parking_lot_question' ? 'psi-gap' : 'off-topic') : suggestion.kind === 'audit-finding' ? 'psi-gap' : 'off-topic',
    title,
    detail,
    nodeId: node?.id,
  });
  await apply({ do: 'setSection', section: 'sessions', json: serializeSessionLog(nextSessions) });
  return isPrep ? 'Saved PHA Prep item to Parking Lot & PSI drawer.' : 'Saved AI suggestion to Parking Lot & PSI drawer.';
}

// Pure logic for CCPS / Energy Institute Bowtie diagrams: model, pure reducer,
// HAZOP/LOPA auto-generation, deterministic non-overlapping layout, and standalone SVG export.
import { moved, newId } from './columns';
import { causeOf, KEY, layerInput, notCounted, rowsOf, setupOf as lopaSetupOf } from './lopa';
import { linkedItems, type Entries, type Entry, type Index } from './model';
import { levelLabel, matrixOf, ratingOf } from './risk';

export const BOWTIES_ID = 'setup:bowties';

export type BarrierType = 'engineered' | 'sis' | 'procedural' | 'alarm' | 'passive' | 'mitigation';
export type BarrierEffectiveness = 'effective' | 'degraded' | 'failed' | 'unassessed';
export type BowtieSide = 'preventive' | 'mitigative';

export type DegradationFactor = {
  id: string;
  factor: string;
  controls: string[];
};

export type BowtieBarrier = {
  id: string;
  title: string;
  barrierType: BarrierType;
  effectiveness: BarrierEffectiveness;
  pfd?: string;
  owner: string;
  linkedSafeguardId?: string;
  degradationFactors: DegradationFactor[];
};

export type BowtieThreat = {
  id: string;
  title: string;
  frequency?: string;
  barriers: BowtieBarrier[];
};

export type BowtieConsequence = {
  id: string;
  title: string;
  severity?: string;
  riskColor?: string;
  barriers: BowtieBarrier[];
};

export type BowtieNodeText = {
  title: string;
  description: string;
};

export type BowtieDiagram = {
  id: string;
  name: string;
  hazard: BowtieNodeText;
  topEvent: BowtieNodeText;
  linkedNodeId?: string;
  linkedScenarioId?: string;
  linkedLopaId?: string;
  threats: BowtieThreat[];
  consequences: BowtieConsequence[];
};

export type BowtieData = {
  diagrams: BowtieDiagram[];
};

export const EMPTY_BOWTIES: BowtieData = { diagrams: [] };

export const BARRIER_TYPES: BarrierType[] = ['engineered', 'sis', 'procedural', 'alarm', 'passive', 'mitigation'];

export const BARRIER_TYPE_LABELS: Record<BarrierType, string> = {
  engineered: 'Engineered',
  sis: 'SIS / SIF',
  procedural: 'Procedural',
  alarm: 'Alarm + Operator',
  passive: 'Passive',
  mitigation: 'Mitigation',
};

export const BARRIER_TYPE_SHORT: Record<BarrierType, string> = {
  engineered: 'ENG',
  sis: 'SIS',
  procedural: 'PROC',
  alarm: 'ALM',
  passive: 'PASS',
  mitigation: 'MIT',
};

export const EFFECTIVENESS_VALUES: BarrierEffectiveness[] = ['effective', 'degraded', 'failed', 'unassessed'];

export const EFFECTIVENESS_LABELS: Record<BarrierEffectiveness, string> = {
  effective: 'Effective',
  degraded: 'Degraded',
  failed: 'Failed',
  unassessed: 'Unassessed',
};

export const EFFECTIVENESS_COLORS: Record<BarrierEffectiveness, { fill: string; tint: string; ink: string }> = {
  effective: { fill: '#15803d', tint: '#dcfce7', ink: '#14532d' },
  degraded: { fill: '#d97706', tint: '#fef3c7', ink: '#92400e' },
  failed: { fill: '#be123c', tint: '#ffe4e6', ink: '#881337' },
  unassessed: { fill: '#64748b', tint: '#f1f5f9', ink: '#334155' },
};

const readCache = new WeakMap<Entry, BowtieData>();

/** Reads the study's Bowtie diagrams from the `setup:bowties` entry. */
export function bowtiesOf(entries: Entries): BowtieData {
  const entry = entries.get(BOWTIES_ID);
  if (!entry) return EMPTY_BOWTIES;
  let data = readCache.get(entry);
  if (!data) {
    try {
      const parsed = JSON.parse(entry.detail) as Partial<BowtieData>;
      data = parsed && Array.isArray(parsed.diagrams) ? { diagrams: parsed.diagrams } : EMPTY_BOWTIES;
    } catch {
      data = EMPTY_BOWTIES;
    }
    readCache.set(entry, data);
  }
  return data;
}

// ---- Factory helpers ----

export function createBlankBarrier(overrides: Partial<BowtieBarrier> = {}): BowtieBarrier {
  return {
    id: overrides.id ?? newId(),
    title: overrides.title ?? 'New barrier',
    barrierType: overrides.barrierType ?? 'engineered',
    effectiveness: overrides.effectiveness ?? 'unassessed',
    ...(overrides.pfd !== undefined ? { pfd: overrides.pfd } : {}),
    owner: overrides.owner ?? '',
    ...(overrides.linkedSafeguardId !== undefined ? { linkedSafeguardId: overrides.linkedSafeguardId } : {}),
    degradationFactors: overrides.degradationFactors ?? [],
  };
}

export function createBlankThreat(overrides: Partial<BowtieThreat> = {}): BowtieThreat {
  return {
    id: overrides.id ?? newId(),
    title: overrides.title ?? 'New threat',
    ...(overrides.frequency !== undefined ? { frequency: overrides.frequency } : {}),
    barriers: overrides.barriers ?? [],
  };
}

export function createBlankConsequence(overrides: Partial<BowtieConsequence> = {}): BowtieConsequence {
  return {
    id: overrides.id ?? newId(),
    title: overrides.title ?? 'New consequence',
    ...(overrides.severity !== undefined ? { severity: overrides.severity } : {}),
    ...(overrides.riskColor !== undefined ? { riskColor: overrides.riskColor } : {}),
    barriers: overrides.barriers ?? [],
  };
}

export function createBlankDiagram(name = 'Untitled Bowtie', id: string = newId()): BowtieDiagram {
  return {
    id,
    name,
    hazard: { title: 'Process Hazard', description: '' },
    topEvent: { title: 'Loss of Containment / Control', description: '' },
    threats: [],
    consequences: [],
  };
}

// ---- Pure reducer ----

export type BowtieEdit =
  | { change: 'createDiagram'; diagram?: BowtieDiagram; id?: string; name?: string }
  | { change: 'deleteDiagram'; diagramId: string }
  | { change: 'renameDiagram'; diagramId: string; name: string }
  | { change: 'setHazard'; diagramId: string; title?: string; description?: string }
  | { change: 'setTopEvent'; diagramId: string; title?: string; description?: string }
  | { change: 'addThreat'; diagramId: string; threat?: Partial<BowtieThreat> }
  | { change: 'updateThreat'; diagramId: string; threatId: string; patch: Partial<Pick<BowtieThreat, 'title' | 'frequency'>> }
  | { change: 'removeThreat'; diagramId: string; threatId: string }
  | { change: 'reorderThreat'; diagramId: string; threatId: string; by: number }
  | { change: 'addConsequence'; diagramId: string; consequence?: Partial<BowtieConsequence> }
  | {
      change: 'updateConsequence';
      diagramId: string;
      consequenceId: string;
      patch: Partial<Pick<BowtieConsequence, 'title' | 'severity' | 'riskColor'>>;
    }
  | { change: 'removeConsequence'; diagramId: string; consequenceId: string }
  | { change: 'reorderConsequence'; diagramId: string; consequenceId: string; by: number }
  | { change: 'addBarrier'; diagramId: string; side: BowtieSide; branchId: string; barrier?: Partial<BowtieBarrier> }
  | {
      change: 'updateBarrier';
      diagramId: string;
      side: BowtieSide;
      branchId: string;
      barrierId: string;
      patch: Partial<Omit<BowtieBarrier, 'id' | 'degradationFactors'>>;
    }
  | { change: 'removeBarrier'; diagramId: string; side: BowtieSide; branchId: string; barrierId: string }
  | { change: 'reorderBarrier'; diagramId: string; side: BowtieSide; branchId: string; barrierId: string; by: number }
  | {
      change: 'addDegradationFactor';
      diagramId: string;
      side: BowtieSide;
      branchId: string;
      barrierId: string;
      factor?: string;
      id?: string;
    }
  | {
      change: 'updateDegradationFactor';
      diagramId: string;
      side: BowtieSide;
      branchId: string;
      barrierId: string;
      factorId: string;
      factor: string;
    }
  | {
      change: 'removeDegradationFactor';
      diagramId: string;
      side: BowtieSide;
      branchId: string;
      barrierId: string;
      factorId: string;
    }
  | {
      change: 'addDegradationControl';
      diagramId: string;
      side: BowtieSide;
      branchId: string;
      barrierId: string;
      factorId: string;
      control: string;
    }
  | {
      change: 'updateDegradationControl';
      diagramId: string;
      side: BowtieSide;
      branchId: string;
      barrierId: string;
      factorId: string;
      controlIndex: number;
      control: string;
    }
  | {
      change: 'removeDegradationControl';
      diagramId: string;
      side: BowtieSide;
      branchId: string;
      barrierId: string;
      factorId: string;
      controlIndex: number;
    };

function mapDiagram(data: BowtieData, diagramId: string, fn: (d: BowtieDiagram) => BowtieDiagram): BowtieData {
  let changed = false;
  const diagrams = data.diagrams.map((d) => {
    if (d.id !== diagramId) return d;
    changed = true;
    return fn(d);
  });
  return changed ? { diagrams } : data;
}

function mapBranchBarriers(
  diagram: BowtieDiagram,
  side: BowtieSide,
  branchId: string,
  fn: (barriers: BowtieBarrier[]) => BowtieBarrier[],
): BowtieDiagram {
  if (side === 'preventive') {
    return {
      ...diagram,
      threats: diagram.threats.map((t) => (t.id === branchId ? { ...t, barriers: fn(t.barriers) } : t)),
    };
  }
  return {
    ...diagram,
    consequences: diagram.consequences.map((c) => (c.id === branchId ? { ...c, barriers: fn(c.barriers) } : c)),
  };
}

function mapBarrier(
  diagram: BowtieDiagram,
  side: BowtieSide,
  branchId: string,
  barrierId: string,
  fn: (barrier: BowtieBarrier) => BowtieBarrier,
): BowtieDiagram {
  return mapBranchBarriers(diagram, side, branchId, (barriers) =>
    barriers.map((b) => (b.id === barrierId ? fn(b) : b)),
  );
}

/** Pure reducer applying any Bowtie edit without mutating the input state. */
export function applyBowtieEdit(data: BowtieData, edit: BowtieEdit): BowtieData {
  switch (edit.change) {
    case 'createDiagram': {
      const diagram = edit.diagram ?? createBlankDiagram(edit.name ?? 'Untitled Bowtie', edit.id ?? newId());
      return { diagrams: [...data.diagrams, diagram] };
    }
    case 'deleteDiagram':
      return { diagrams: data.diagrams.filter((d) => d.id !== edit.diagramId) };
    case 'renameDiagram':
      return mapDiagram(data, edit.diagramId, (d) => ({ ...d, name: edit.name }));
    case 'setHazard':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        hazard: {
          title: edit.title !== undefined ? edit.title : d.hazard.title,
          description: edit.description !== undefined ? edit.description : d.hazard.description,
        },
      }));
    case 'setTopEvent':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        topEvent: {
          title: edit.title !== undefined ? edit.title : d.topEvent.title,
          description: edit.description !== undefined ? edit.description : d.topEvent.description,
        },
      }));
    case 'addThreat':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        threats: [...d.threats, createBlankThreat(edit.threat)],
      }));
    case 'updateThreat':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        threats: d.threats.map((t) => (t.id === edit.threatId ? { ...t, ...edit.patch } : t)),
      }));
    case 'removeThreat':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        threats: d.threats.filter((t) => t.id !== edit.threatId),
      }));
    case 'reorderThreat':
      return mapDiagram(data, edit.diagramId, (d) => {
        const idx = d.threats.findIndex((t) => t.id === edit.threatId);
        if (idx < 0) return d;
        return { ...d, threats: moved(d.threats, idx, edit.by) };
      });
    case 'addConsequence':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        consequences: [...d.consequences, createBlankConsequence(edit.consequence)],
      }));
    case 'updateConsequence':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        consequences: d.consequences.map((c) => (c.id === edit.consequenceId ? { ...c, ...edit.patch } : c)),
      }));
    case 'removeConsequence':
      return mapDiagram(data, edit.diagramId, (d) => ({
        ...d,
        consequences: d.consequences.filter((c) => c.id !== edit.consequenceId),
      }));
    case 'reorderConsequence':
      return mapDiagram(data, edit.diagramId, (d) => {
        const idx = d.consequences.findIndex((c) => c.id === edit.consequenceId);
        if (idx < 0) return d;
        return { ...d, consequences: moved(d.consequences, idx, edit.by) };
      });
    case 'addBarrier':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBranchBarriers(d, edit.side, edit.branchId, (barriers) => [
          ...barriers,
          createBlankBarrier({
            barrierType: edit.side === 'mitigative' ? 'mitigation' : 'engineered',
            ...edit.barrier,
          }),
        ]),
      );
    case 'updateBarrier':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBarrier(d, edit.side, edit.branchId, edit.barrierId, (b) => ({ ...b, ...edit.patch })),
      );
    case 'removeBarrier':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBranchBarriers(d, edit.side, edit.branchId, (barriers) => barriers.filter((b) => b.id !== edit.barrierId)),
      );
    case 'reorderBarrier':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBranchBarriers(d, edit.side, edit.branchId, (barriers) => {
          const idx = barriers.findIndex((b) => b.id === edit.barrierId);
          return idx < 0 ? barriers : moved(barriers, idx, edit.by);
        }),
      );
    case 'addDegradationFactor':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBarrier(d, edit.side, edit.branchId, edit.barrierId, (b) => ({
          ...b,
          degradationFactors: [
            ...b.degradationFactors,
            { id: edit.id ?? newId(), factor: edit.factor ?? 'Degradation factor', controls: [] },
          ],
        })),
      );
    case 'updateDegradationFactor':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBarrier(d, edit.side, edit.branchId, edit.barrierId, (b) => ({
          ...b,
          degradationFactors: b.degradationFactors.map((df) =>
            df.id === edit.factorId ? { ...df, factor: edit.factor } : df,
          ),
        })),
      );
    case 'removeDegradationFactor':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBarrier(d, edit.side, edit.branchId, edit.barrierId, (b) => ({
          ...b,
          degradationFactors: b.degradationFactors.filter((df) => df.id !== edit.factorId),
        })),
      );
    case 'addDegradationControl':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBarrier(d, edit.side, edit.branchId, edit.barrierId, (b) => ({
          ...b,
          degradationFactors: b.degradationFactors.map((df) =>
            df.id === edit.factorId ? { ...df, controls: [...df.controls, edit.control] } : df,
          ),
        })),
      );
    case 'updateDegradationControl':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBarrier(d, edit.side, edit.branchId, edit.barrierId, (b) => ({
          ...b,
          degradationFactors: b.degradationFactors.map((df) =>
            df.id === edit.factorId
              ? { ...df, controls: df.controls.map((c, i) => (i === edit.controlIndex ? edit.control : c)) }
              : df,
          ),
        })),
      );
    case 'removeDegradationControl':
      return mapDiagram(data, edit.diagramId, (d) =>
        mapBarrier(d, edit.side, edit.branchId, edit.barrierId, (b) => ({
          ...b,
          degradationFactors: b.degradationFactors.map((df) =>
            df.id === edit.factorId
              ? { ...df, controls: df.controls.filter((_, i) => i !== edit.controlIndex) }
              : df,
          ),
        })),
      );
  }
}

// ---- Auto-generation from HAZOP / LOPA ----

/** Infers a CCPS barrier category from a safeguard or IPL description. */
export function inferBarrierType(text: string): BarrierType {
  const lower = text.toLowerCase();
  if (/\b(sis|sif|esd|interlock|trip|shutdown|sil\s*[1-4])\b/.test(lower)) return 'sis';
  if (/\b(alarm|alert|indicator|annunciator|high[- ]level|low[- ]level|lah|lal|pah|tah)\b/.test(lower)) return 'alarm';
  if (/\b(sop|procedure|operator|training|permit|checklist|inspection|administrative)\b/.test(lower)) return 'procedural';
  if (/\b(dike|bund|berm|containment|rupture\s*dis[ck]|psv|prv|relief|blast\s*wall|passive)\b/.test(lower)) return 'passive';
  if (/\b(deluge|firewater|sprinkler|scrubber|flare|mitigat|emergency\s*response|ppe)\b/.test(lower)) return 'mitigation';
  return 'engineered';
}

/** Builds a populated Bowtie diagram from a HAZOP scenario (cause) entry. */
export function bowtieFromScenario(entries: Entries, index: Index, scenarioId: string): BowtieDiagram | null {
  const scenario = entries.get(scenarioId);
  if (!scenario || scenario.kind !== 'scenario') return null;

  const deviation = scenario.parent ? entries.get(scenario.parent) : undefined;
  const node = deviation?.parent ? entries.get(deviation.parent) : undefined;
  const matrix = matrixOf(entries);

  // Pick the most recent rated stage (e.g., residual/after if present, else initial/before).
  let severity: string | undefined;
  let riskColor: string | undefined;
  for (let i = matrix.stages.length - 1; i >= 0; i--) {
    const rating = ratingOf(matrix, scenario, matrix.stages[i].id);
    if (rating.worst) {
      severity = levelLabel(rating.worst.severity);
      riskColor = rating.worst.risk.color;
      break;
    }
    const firstSev = Object.values(rating.severities)[0];
    if (firstSev && !severity) severity = levelLabel(firstSev);
  }

  const safeguards = linkedItems(entries, index, scenario.id, 'safeguard');
  const preventiveBarriers: BowtieBarrier[] = safeguards.map(({ item }) =>
    createBlankBarrier({
      title: item.text || 'Safeguard',
      barrierType: inferBarrierType(item.text),
      effectiveness: 'unassessed',
      owner: '',
      linkedSafeguardId: item.id,
    }),
  );

  const nodeTitle = node?.text?.trim() || 'Process Hazard';
  const deviationTitle = deviation?.text?.trim() || 'Loss of Control';
  const name = node?.text?.trim() ? `${nodeTitle} — ${deviationTitle}` : deviationTitle;

  return {
    id: newId(),
    name,
    hazard: {
      title: nodeTitle,
      description: node?.detail?.trim() ?? '',
    },
    topEvent: {
      title: deviationTitle,
      description: deviation?.detail?.trim() ?? '',
    },
    ...(node ? { linkedNodeId: node.id } : {}),
    linkedScenarioId: scenario.id,
    threats: [
      createBlankThreat({
        title: scenario.text.trim() || 'Initiating cause',
        barriers: preventiveBarriers,
      }),
    ],
    consequences: [
      createBlankConsequence({
        title: scenario.detail.trim() || 'Consequence',
        ...(severity ? { severity } : {}),
        ...(riskColor ? { riskColor } : {}),
        barriers: [],
      }),
    ],
  };
}

/** Builds a populated Bowtie diagram from a LOPA sheet entry. */
export function bowtieFromLopa(entries: Entries, index: Index, lopaId: string): BowtieDiagram | null {
  const sheet = entries.get(lopaId);
  if (!sheet || sheet.kind !== 'lopa') return null;

  const from = causeOf(entries, sheet);
  const setup = lopaSetupOf(entries);
  const matrix = matrixOf(entries);
  const layers = rowsOf(index, sheet.id, 'layer');

  const preventiveBarriers: BowtieBarrier[] = layers.map((layer) => {
    const input = layerInput(layer, setup);
    const reason = notCounted(input, setup);
    const effectiveness: BarrierEffectiveness =
      reason === null ? 'effective' : !input.pfd.trim() ? 'unassessed' : 'degraded';
    const linkedSafeguardId = layer.values[KEY.from] || undefined;
    return createBlankBarrier({
      title: layer.text.trim() || 'Protection layer',
      barrierType: inferBarrierType(layer.text),
      effectiveness,
      ...(input.pfd.trim() ? { pfd: input.pfd.trim() } : {}),
      owner: '',
      ...(linkedSafeguardId ? { linkedSafeguardId } : {}),
    });
  });

  const sevId = sheet.values[KEY.severity] ?? '';
  const sevLevel = matrix.severities.find((s) => s.id === sevId);
  const severity = sevLevel ? levelLabel(sevLevel) : sevId.trim() || undefined;

  let riskColor: string | undefined;
  if (from?.cause) {
    for (let i = matrix.stages.length - 1; i >= 0; i--) {
      const rating = ratingOf(matrix, from.cause, matrix.stages[i].id);
      if (rating.worst) {
        riskColor = rating.worst.risk.color;
        break;
      }
    }
  }
  if (!riskColor && sevLevel && matrix.risks.length > 0) {
    const col = matrix.severities.indexOf(sevLevel);
    let highestIdx = -1;
    for (const row of matrix.cells) {
      const riskIdx = matrix.risks.findIndex((r) => r.id === row?.[col]);
      if (riskIdx > highestIdx) highestIdx = riskIdx;
    }
    if (highestIdx >= 0) riskColor = matrix.risks[highestIdx].color;
  }

  const hazardTitle = from?.node.text.trim() || sheet.text.trim() || 'Process Hazard';
  const topEventTitle = from?.deviation.text.trim() || sheet.text.trim() || 'Loss of Control';
  const name = sheet.text.trim() || `${hazardTitle} — ${topEventTitle}`;
  const frequency = sheet.values[KEY.frequency]?.trim() || undefined;

  return {
    id: newId(),
    name,
    hazard: {
      title: hazardTitle,
      description: from?.node.detail.trim() ?? '',
    },
    topEvent: {
      title: topEventTitle,
      description: sheet.detail.trim() || from?.deviation.detail.trim() || '',
    },
    ...(from?.node ? { linkedNodeId: from.node.id } : {}),
    ...(from?.cause ? { linkedScenarioId: from.cause.id } : {}),
    linkedLopaId: sheet.id,
    threats: [
      createBlankThreat({
        title: sheet.values[KEY.event]?.trim() || from?.cause.text.trim() || 'Initiating event',
        ...(frequency ? { frequency } : {}),
        barriers: preventiveBarriers,
      }),
    ],
    consequences: [
      createBlankConsequence({
        title: sheet.detail.trim() || from?.cause.detail.trim() || sheet.text.trim() || 'Consequence',
        ...(severity ? { severity } : {}),
        ...(riskColor ? { riskColor } : {}),
        barriers: [],
      }),
    ],
  };
}

// ---- Deterministic SVG Layout ----

export type Box = { x: number; y: number; width: number; height: number };

export type LayoutHazard = Box & {
  title: string;
  description: string;
};

export type LayoutTopEvent = Box & {
  cx: number;
  cy: number;
  r: number;
  title: string;
  description: string;
};

export type LayoutBarrier = Box & {
  id: string;
  side: BowtieSide;
  branchId: string;
  barrier: BowtieBarrier;
};

export type LayoutThreat = Box & {
  id: string;
  threat: BowtieThreat;
  barriers: LayoutBarrier[];
  addBarrierPos: { x: number; y: number };
};

export type LayoutConsequence = Box & {
  id: string;
  consequence: BowtieConsequence;
  barriers: LayoutBarrier[];
  addBarrierPos: { x: number; y: number };
};

export type LayoutConnector = {
  id: string;
  kind:
    | 'hazard-to-top'
    | 'threat-to-barrier'
    | 'barrier-to-barrier'
    | 'barrier-to-top'
    | 'threat-to-top'
    | 'top-to-barrier'
    | 'barrier-to-consequence'
    | 'top-to-consequence';
  d: string;
  branchId?: string;
};

export type BowtieLayout = {
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  hazard: LayoutHazard;
  topEvent: LayoutTopEvent;
  threats: LayoutThreat[];
  consequences: LayoutConsequence[];
  connectors: LayoutConnector[];
  addThreatPos: { x: number; y: number };
  addConsequencePos: { x: number; y: number };
};

const LAYOUT = {
  padX: 48,
  padY: 40,
  hazardW: 256,
  hazardH: 88,
  hazardGap: 48,
  topEventR: 68,
  threatW: 204,
  threatH: 82,
  consequenceW: 204,
  consequenceH: 82,
  barrierW: 176,
  barrierH: 88,
  barrierGap: 32,
  wingEndGap: 56,
  knotGap: 72,
  rowGap: 28,
  bottomAffordance: 52,
};

function cubicCurve(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(24, Math.abs(x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

/** Computes a deterministic, strictly non-overlapping 2D layout for a Bowtie diagram. */
export function layoutBowtie(diagram: BowtieDiagram): BowtieLayout {
  const rowHeight = Math.max(LAYOUT.threatH, LAYOUT.barrierH, LAYOUT.consequenceH);
  const rowPitch = rowHeight + LAYOUT.rowGap;

  const maxPrev = Math.max(0, ...diagram.threats.map((t) => t.barriers.length));
  const maxMit = Math.max(0, ...diagram.consequences.map((c) => c.barriers.length));

  const leftBarriersSpan = maxPrev > 0 ? maxPrev * LAYOUT.barrierW + (maxPrev - 1) * LAYOUT.barrierGap : 0;
  const rightBarriersSpan = maxMit > 0 ? maxMit * LAYOUT.barrierW + (maxMit - 1) * LAYOUT.barrierGap : 0;

  const leftWingW =
    LAYOUT.threatW + (maxPrev > 0 ? LAYOUT.wingEndGap + leftBarriersSpan + LAYOUT.knotGap : LAYOUT.knotGap + 40);
  const rightWingW =
    LAYOUT.consequenceW + (maxMit > 0 ? LAYOUT.knotGap + rightBarriersSpan + LAYOUT.wingEndGap : LAYOUT.knotGap + 40);

  const centerX = Math.max(LAYOUT.padX + leftWingW + LAYOUT.topEventR, LAYOUT.padX + LAYOUT.hazardW / 2);
  const totalWidth = Math.max(
    centerX + LAYOUT.topEventR + rightWingW + LAYOUT.padX,
    centerX + LAYOUT.hazardW / 2 + LAYOUT.padX,
  );

  const leftRowsH = diagram.threats.length > 0 ? diagram.threats.length * rowPitch - LAYOUT.rowGap : 0;
  const rightRowsH = diagram.consequences.length > 0 ? diagram.consequences.length * rowPitch - LAYOUT.rowGap : 0;
  const wingAreaH = Math.max(leftRowsH, rightRowsH, LAYOUT.topEventR * 2);

  const hazardY = LAYOUT.padY;
  const wingTop = hazardY + LAYOUT.hazardH + LAYOUT.hazardGap;
  const centerY = wingTop + wingAreaH / 2;
  const totalHeight = wingTop + wingAreaH + LAYOUT.padY + LAYOUT.bottomAffordance;

  const hazard: LayoutHazard = {
    x: centerX - LAYOUT.hazardW / 2,
    y: hazardY,
    width: LAYOUT.hazardW,
    height: LAYOUT.hazardH,
    title: diagram.hazard.title,
    description: diagram.hazard.description,
  };

  const topEvent: LayoutTopEvent = {
    x: centerX - LAYOUT.topEventR,
    y: centerY - LAYOUT.topEventR,
    width: LAYOUT.topEventR * 2,
    height: LAYOUT.topEventR * 2,
    cx: centerX,
    cy: centerY,
    r: LAYOUT.topEventR,
    title: diagram.topEvent.title,
    description: diagram.topEvent.description,
  };

  const connectors: LayoutConnector[] = [
    {
      id: 'conn-hazard-top',
      kind: 'hazard-to-top',
      d: `M ${centerX} ${hazard.y + hazard.height} L ${centerX} ${topEvent.cy - topEvent.r}`,
    },
  ];

  // Left wing: Threats -> Preventive Barriers -> Top Event
  const threatX = centerX - LAYOUT.topEventR - leftWingW;
  const leftStartY = centerY - leftRowsH / 2;
  const prevSlotStartX = threatX + LAYOUT.threatW + LAYOUT.wingEndGap;

  const threats: LayoutThreat[] = diagram.threats.map((threat, i) => {
    const rowMidY = leftStartY + i * rowPitch + rowHeight / 2;
    const tBox: Box = {
      x: threatX,
      y: rowMidY - LAYOUT.threatH / 2,
      width: LAYOUT.threatW,
      height: LAYOUT.threatH,
    };

    const barriers: LayoutBarrier[] = threat.barriers.map((barrier, bi) => ({
      id: barrier.id,
      side: 'preventive',
      branchId: threat.id,
      barrier,
      x: prevSlotStartX + bi * (LAYOUT.barrierW + LAYOUT.barrierGap),
      y: rowMidY - LAYOUT.barrierH / 2,
      width: LAYOUT.barrierW,
      height: LAYOUT.barrierH,
    }));

    const knotLeftX = topEvent.cx - topEvent.r;
    if (barriers.length === 0) {
      connectors.push({
        id: `conn-t-top-${threat.id}`,
        kind: 'threat-to-top',
        branchId: threat.id,
        d: cubicCurve(tBox.x + tBox.width, rowMidY, knotLeftX, topEvent.cy),
      });
    } else {
      connectors.push({
        id: `conn-t-b-${threat.id}-${barriers[0].id}`,
        kind: 'threat-to-barrier',
        branchId: threat.id,
        d: cubicCurve(tBox.x + tBox.width, rowMidY, barriers[0].x, rowMidY),
      });
      for (let bi = 0; bi < barriers.length - 1; bi++) {
        const a = barriers[bi];
        const b = barriers[bi + 1];
        connectors.push({
          id: `conn-b-b-${a.id}-${b.id}`,
          kind: 'barrier-to-barrier',
          branchId: threat.id,
          d: cubicCurve(a.x + a.width, rowMidY, b.x, rowMidY),
        });
      }
      const last = barriers[barriers.length - 1];
      connectors.push({
        id: `conn-b-top-${last.id}`,
        kind: 'barrier-to-top',
        branchId: threat.id,
        d: cubicCurve(last.x + last.width, rowMidY, knotLeftX, topEvent.cy),
      });
    }

    const addBarrierPos =
      barriers.length > 0
        ? {
            x: (barriers[barriers.length - 1].x + barriers[barriers.length - 1].width + knotLeftX) / 2,
            y: rowMidY,
          }
        : {
            x: (tBox.x + tBox.width + knotLeftX) / 2,
            y: rowMidY,
          };

    return {
      ...tBox,
      id: threat.id,
      threat,
      barriers,
      addBarrierPos,
    };
  });

  // Right wing: Top Event -> Mitigative Barriers -> Consequences
  const conseqX = centerX + LAYOUT.topEventR + rightWingW - LAYOUT.consequenceW;
  const rightStartY = centerY - rightRowsH / 2;
  const mitSlotStartX = topEvent.cx + topEvent.r + LAYOUT.knotGap;

  const consequences: LayoutConsequence[] = diagram.consequences.map((consequence, i) => {
    const rowMidY = rightStartY + i * rowPitch + rowHeight / 2;
    const cBox: Box = {
      x: conseqX,
      y: rowMidY - LAYOUT.consequenceH / 2,
      width: LAYOUT.consequenceW,
      height: LAYOUT.consequenceH,
    };

    const barriers: LayoutBarrier[] = consequence.barriers.map((barrier, bi) => ({
      id: barrier.id,
      side: 'mitigative',
      branchId: consequence.id,
      barrier,
      x: mitSlotStartX + bi * (LAYOUT.barrierW + LAYOUT.barrierGap),
      y: rowMidY - LAYOUT.barrierH / 2,
      width: LAYOUT.barrierW,
      height: LAYOUT.barrierH,
    }));

    const knotRightX = topEvent.cx + topEvent.r;
    if (barriers.length === 0) {
      connectors.push({
        id: `conn-top-c-${consequence.id}`,
        kind: 'top-to-consequence',
        branchId: consequence.id,
        d: cubicCurve(knotRightX, topEvent.cy, cBox.x, rowMidY),
      });
    } else {
      connectors.push({
        id: `conn-top-b-${barriers[0].id}`,
        kind: 'top-to-barrier',
        branchId: consequence.id,
        d: cubicCurve(knotRightX, topEvent.cy, barriers[0].x, rowMidY),
      });
      for (let bi = 0; bi < barriers.length - 1; bi++) {
        const a = barriers[bi];
        const b = barriers[bi + 1];
        connectors.push({
          id: `conn-b-b-${a.id}-${b.id}`,
          kind: 'barrier-to-barrier',
          branchId: consequence.id,
          d: cubicCurve(a.x + a.width, rowMidY, b.x, rowMidY),
        });
      }
      const last = barriers[barriers.length - 1];
      connectors.push({
        id: `conn-b-c-${last.id}-${consequence.id}`,
        kind: 'barrier-to-consequence',
        branchId: consequence.id,
        d: cubicCurve(last.x + last.width, rowMidY, cBox.x, rowMidY),
      });
    }

    const addBarrierPos =
      barriers.length > 0
        ? {
            x: (barriers[barriers.length - 1].x + barriers[barriers.length - 1].width + cBox.x) / 2,
            y: rowMidY,
          }
        : {
            x: (knotRightX + cBox.x) / 2,
            y: rowMidY,
          };

    return {
      ...cBox,
      id: consequence.id,
      consequence,
      barriers,
      addBarrierPos,
    };
  });

  const addThreatPos = {
    x: threatX + LAYOUT.threatW / 2,
    y: threats.length > 0 ? threats[threats.length - 1].y + LAYOUT.threatH + 28 : centerY,
  };

  const addConsequencePos = {
    x: conseqX + LAYOUT.consequenceW / 2,
    y: consequences.length > 0 ? consequences[consequences.length - 1].y + LAYOUT.consequenceH + 28 : centerY,
  };

  return {
    width: Math.ceil(totalWidth),
    height: Math.ceil(totalHeight),
    centerX,
    centerY,
    hazard,
    topEvent,
    threats,
    consequences,
    connectors,
    addThreatPos,
    addConsequencePos,
  };
}

// ---- Standalone SVG export ----

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Wraps plain text into at most `maxLines` lines of roughly `maxChars` characters. */
export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const cleaned = text.trim().replace(/\s+/g, ' ');
  if (!cleaned) return [''];
  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (lines.length === maxLines) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] = last.length >= maxChars ? `${last.slice(0, maxChars - 1)}…` : `${last}…`;
        return lines;
      }
      current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
    }
  }
  if (current) {
    if (lines.length < maxLines) lines.push(current);
    else {
      const last = lines[maxLines - 1];
      lines[maxLines - 1] = last.endsWith('…') ? last : `${last.slice(0, Math.max(1, maxChars - 1))}…`;
    }
  }
  return lines;
}

function renderLines(
  lines: string[],
  x: number,
  startY: number,
  lineHeight: number,
  attrs: string,
): string {
  return lines
    .map(
      (line, i) =>
        `<text x="${x}" y="${startY + i * lineHeight}" ${attrs}>${escapeXml(line)}</text>`,
    )
    .join('');
}

function renderBarrierCardSvg(b: LayoutBarrier): string {
  const eff = EFFECTIVENESS_COLORS[b.barrier.effectiveness];
  const typeTag = BARRIER_TYPE_SHORT[b.barrier.barrierType];
  const titleLines = wrapText(b.barrier.title || 'Barrier', 20, 2);
  const metaParts: string[] = [];
  if (b.barrier.pfd?.trim()) metaParts.push(`PFD ${b.barrier.pfd.trim()}`);
  if (b.barrier.owner.trim()) metaParts.push(b.barrier.owner.trim());
  const metaText = metaParts.join(' · ');
  const dfCount = b.barrier.degradationFactors.length;

  return [
    `<g class="bw-barrier" data-id="${escapeXml(b.id)}">`,
    `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="7" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.25" filter="url(#bw-shadow)"/>`,
    // Effectiveness color strip on the left
    `<rect x="${b.x}" y="${b.y}" width="6" height="${b.height}" rx="3" fill="${eff.fill}"/>`,
    // Type badge
    `<rect x="${b.x + 12}" y="${b.y + 8}" width="36" height="16" rx="4" fill="#eef2f6"/>`,
    `<text x="${b.x + 30}" y="${b.y + 19}" text-anchor="middle" font-size="9" font-weight="700" fill="#334155">${escapeXml(typeTag)}</text>`,
    // Effectiveness pill
    `<rect x="${b.x + 54}" y="${b.y + 8}" width="68" height="16" rx="8" fill="${eff.tint}"/>`,
    `<text x="${b.x + 88}" y="${b.y + 19}" text-anchor="middle" font-size="9" font-weight="600" fill="${eff.ink}">${escapeXml(EFFECTIVENESS_LABELS[b.barrier.effectiveness])}</text>`,
    // Degradation factor badge if present
    dfCount > 0
      ? `<rect x="${b.x + b.width - 36}" y="${b.y + 8}" width="28" height="16" rx="8" fill="#fef3c7" stroke="#f59e0b" stroke-width="0.75"/>` +
        `<text x="${b.x + b.width - 22}" y="${b.y + 19}" text-anchor="middle" font-size="9" font-weight="700" fill="#92400e">DF ${dfCount}</text>`
      : '',
    // Title
    renderLines(titleLines, b.x + 14, b.y + 40, 15, 'font-size="11.5" font-weight="600" fill="#18212d"'),
    // Meta footer
    metaText
      ? `<text x="${b.x + 14}" y="${b.y + b.height - 10}" font-size="9.5" fill="#4a5567">${escapeXml(wrapText(metaText, 26, 1)[0])}</text>`
      : '',
    `</g>`,
  ].join('');
}

/** Renders a crisp, self-contained, XML-well-formed standalone SVG for download or report embedding. */
export function renderBowtieSvg(diagram: BowtieDiagram): string {
  const layout = layoutBowtie(diagram);
  const hazardTitleLines = wrapText(layout.hazard.title || 'Hazard', 26, 2);
  const topLines = wrapText(layout.topEvent.title || 'Top Event', 14, 3);

  const connectorsSvg = layout.connectors
    .map((c) => {
      const stroke = c.kind === 'hazard-to-top' ? '#92400e' : '#94a3b8';
      const dash = c.kind === 'hazard-to-top' ? ' stroke-dasharray="5 4"' : '';
      return `<path d="${c.d}" fill="none" stroke="${stroke}" stroke-width="2"${dash}/>`;
    })
    .join('');

  const threatsSvg = layout.threats
    .map((t) => {
      const lines = wrapText(t.threat.title || 'Threat', 23, 2);
      const freq = t.threat.frequency?.trim();
      const card = [
        `<g class="bw-threat" data-id="${escapeXml(t.id)}">`,
        `<rect x="${t.x}" y="${t.y}" width="${t.width}" height="${t.height}" rx="8" fill="#eff6ff" stroke="#2563eb" stroke-width="1.5" filter="url(#bw-shadow)"/>`,
        `<text x="${t.x + 12}" y="${t.y + 18}" font-size="9" font-weight="700" letter-spacing="0.6" fill="#1d4ed8">THREAT</text>`,
        freq
          ? `<text x="${t.x + t.width - 10}" y="${t.y + 18}" text-anchor="end" font-size="9.5" font-weight="600" fill="#1e40af">${escapeXml(wrapText(freq, 16, 1)[0])}</text>`
          : '',
        renderLines(lines, t.x + 12, t.y + 38, 16, 'font-size="12" font-weight="600" fill="#18212d"'),
        `</g>`,
      ].join('');
      return card + t.barriers.map(renderBarrierCardSvg).join('');
    })
    .join('');

  const consequencesSvg = layout.consequences
    .map((c) => {
      const lines = wrapText(c.consequence.title || 'Consequence', 23, 2);
      const sev = c.consequence.severity?.trim();
      const accent = c.consequence.riskColor?.trim() || '#be123c';
      const card = [
        `<g class="bw-consequence" data-id="${escapeXml(c.id)}">`,
        `<rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="8" fill="#fff1f2" stroke="${escapeXml(accent)}" stroke-width="1.5" filter="url(#bw-shadow)"/>`,
        `<rect x="${c.x + c.width - 7}" y="${c.y}" width="7" height="${c.height}" rx="3" fill="${escapeXml(accent)}"/>`,
        `<text x="${c.x + 12}" y="${c.y + 18}" font-size="9" font-weight="700" letter-spacing="0.6" fill="#9f1239">CONSEQUENCE</text>`,
        sev
          ? `<text x="${c.x + c.width - 14}" y="${c.y + 18}" text-anchor="end" font-size="9.5" font-weight="600" fill="#881337">${escapeXml(wrapText(sev, 16, 1)[0])}</text>`
          : '',
        renderLines(lines, c.x + 12, c.y + 38, 16, 'font-size="12" font-weight="600" fill="#18212d"'),
        `</g>`,
      ].join('');
      return c.barriers.map(renderBarrierCardSvg).join('') + card;
    })
    .join('');

  const hazardSvg = [
    `<g class="bw-hazard">`,
    `<rect x="${layout.hazard.x}" y="${layout.hazard.y}" width="${layout.hazard.width}" height="${layout.hazard.height}" rx="8" fill="#fffbeb" stroke="#18212d" stroke-width="1.75" filter="url(#bw-shadow)"/>`,
    `<rect x="${layout.hazard.x + 1}" y="${layout.hazard.y + 1}" width="${layout.hazard.width - 2}" height="20" rx="7" fill="url(#bw-hazard-stripes)"/>`,
    `<rect x="${layout.hazard.x + 1}" y="${layout.hazard.y + 14}" width="${layout.hazard.width - 2}" height="7" fill="url(#bw-hazard-stripes)"/>`,
    `<rect x="${layout.hazard.x + layout.hazard.width / 2 - 34}" y="${layout.hazard.y + 4}" width="68" height="14" rx="3" fill="#18212d"/>`,
    `<text x="${layout.hazard.x + layout.hazard.width / 2}" y="${layout.hazard.y + 14}" text-anchor="middle" font-size="9" font-weight="700" letter-spacing="0.8" fill="#facc15">HAZARD</text>`,
    renderLines(
      hazardTitleLines,
      layout.hazard.x + layout.hazard.width / 2,
      layout.hazard.y + 44,
      16,
      'text-anchor="middle" font-size="13" font-weight="700" fill="#18212d"',
    ),
    `</g>`,
  ].join('');

  const topEventStartY = layout.topEvent.cy - ((topLines.length - 1) * 15) / 2 + 8;
  const topEventSvg = [
    `<g class="bw-top-event">`,
    `<circle cx="${layout.topEvent.cx}" cy="${layout.topEvent.cy}" r="${layout.topEvent.r}" fill="url(#bw-top-grad)" stroke="#9a3412" stroke-width="2.5" filter="url(#bw-shadow)"/>`,
    `<text x="${layout.topEvent.cx}" y="${layout.topEvent.cy - 28}" text-anchor="middle" font-size="9" font-weight="700" letter-spacing="0.8" fill="#ffedd5">TOP EVENT</text>`,
    renderLines(
      topLines,
      layout.topEvent.cx,
      topEventStartY,
      15,
      'text-anchor="middle" font-size="12" font-weight="700" fill="#ffffff"',
    ),
    `</g>`,
  ].join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" font-family="'Segoe UI Variable Text', 'IBM Plex Sans', system-ui, sans-serif">`,
    `<title>${escapeXml(diagram.name || 'Bowtie Diagram')}</title>`,
    `<defs>`,
    `<pattern id="bw-hazard-stripes" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`,
    `<rect width="14" height="14" fill="#facc15"/>`,
    `<rect width="7" height="14" fill="#18212d"/>`,
    `</pattern>`,
    `<radialGradient id="bw-top-grad" cx="35%" cy="30%" r="70%">`,
    `<stop offset="0%" stop-color="#fb923c"/>`,
    `<stop offset="55%" stop-color="#ea580c"/>`,
    `<stop offset="100%" stop-color="#b91c1c"/>`,
    `</radialGradient>`,
    `<filter id="bw-shadow" x="-8%" y="-8%" width="116%" height="124%">`,
    `<feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="#18212d" flood-opacity="0.1"/>`,
    `</filter>`,
    `</defs>`,
    `<rect width="${layout.width}" height="${layout.height}" fill="#f8fafc"/>`,
    `<g class="bw-connectors">${connectorsSvg}</g>`,
    threatsSvg,
    consequencesSvg,
    hazardSvg,
    topEventSvg,
    `</svg>`,
  ].join('');
}

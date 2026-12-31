// A pin dropped on a P&ID becomes a row on the worksheet, with a node and
// deviation made for it when there are none yet.
import type { Action } from '../study/api';
import { setupOf } from '../study/hazop';
import { buildIndex, created, DEFAULT_DEVIATIONS, type Entries, type Patch } from '../study/model';
import { nextPinLabel, pidStudioOf } from '../pid/pid-studio';
import type { CreatePhaFromPinRequest, CreatePhaFromPinResult } from '../pid/PidStudioScreen';
import { withSessionStamp } from './study-actions';

export async function createPhaFromPin(
  req: CreatePhaFromPinRequest,
  latest: () => Entries,
  apply: (action: Action) => Promise<Patch>,
  openNodeId?: string,
): Promise<CreatePhaFromPinResult | null> {
  const curEntries = latest(), curIndex = buildIndex(curEntries), curPid = pidStudioOf(curEntries);
  let targetNodeId = req.nodeId && curIndex.nodes.some((n) => n.id === req.nodeId) ? req.nodeId : '';
  let firstCreatedDevId = '';
  if (!targetNodeId) {
    if (req.newNodeName?.trim() || curIndex.nodes.length === 0) {
      const name = req.newNodeName?.trim() || `Node ${curIndex.nodes.length + 1}`;
      const nPatch = await apply({ do: 'addNode', name, intent: '', deviations: setupOf(curEntries).nodeTypes[0]?.deviations ?? DEFAULT_DEVIATIONS });
      const addedNode = created(nPatch, 'node');
      if (!addedNode) return null;
      targetNodeId = addedNode.id;
      firstCreatedDevId = created(nPatch, 'deviation')?.id ?? '';
    } else targetNodeId = openNodeId ?? curIndex.nodes[0]!.id;
  }

  let targetDevId = req.deviationId && latest().get(req.deviationId)?.parent === targetNodeId ? req.deviationId : '';
  if (!targetDevId) {
    const devName = req.newDeviationName?.trim();
    const latestEntries = latest();
    const latestIndex = buildIndex(latestEntries);
    if (devName) targetDevId = created(await apply({ do: 'addDeviation', node: targetNodeId, name: devName }), 'deviation')?.id ?? '';
    else targetDevId = latestIndex.childrenOf(targetNodeId)[0]?.id ?? firstCreatedDevId ?? '';
    if (!targetDevId) targetDevId = created(await apply({ do: 'addDeviation', node: targetNodeId, name: 'General' }), 'deviation')?.id ?? '';
    if (!targetDevId) return null;
  }

  const latestEntries = latest();
  const addedScenario = created(
    await apply(
      withSessionStamp(latestEntries, {
        do: 'addScenario',
        deviation: targetDevId,
        after: null,
        cause: req.pinMode === 'cause' ? req.text : '',
        ...(req.pinMode === 'consequence' ? { consequence: req.text } : {}),
      }),
    ),
    'scenario',
  );
  if (!addedScenario) return null;
  return { nodeId: targetNodeId, deviationId: targetDevId, scenarioId: addedScenario.id, label: nextPinLabel(curPid.pins, req.pinMode) };
}

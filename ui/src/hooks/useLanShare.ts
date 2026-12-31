import { useCallback, useEffect, useState, type MutableRefObject } from 'react';
import { lanRoom, type LanStatus } from '../api';
import type { Entries, Entry, Patch } from '../model';

export interface UseLanShareOptions {
  study: { path: string; entries: Entries } | null;
  node: Entry | undefined;
  pidEntry: Entry | undefined;
  entriesRef: MutableRefObject<Entries>;
  receive: (patch: Patch) => void;
  onRemotePatch: () => void;
  onSelectRemoteScenario: (target: { nodeId?: string; deviationId?: string; scenarioId: string }) => void;
  onStarted: () => void;
}

export interface LanShareController {
  lanShareOpen: boolean;
  setLanShareOpen: (open: boolean) => void;
  lanStatus: LanStatus | null;
  lanBusy: boolean;
  lanError: string | null;
  lanRunning: boolean;
  openLanShare: () => void;
  startLanShare: () => Promise<void>;
  stopLanShare: () => Promise<void>;
  setLanControl: (clientId: string | null) => Promise<void>;
  kickLanClient: (clientId: string) => Promise<void>;
  handleScribeCellChange: (cell: string | null) => void;
}

/**
 * Manages LAN Shared Room View lifecycle, facilitator control handoff,
 * remote patch reception, scribe active-cell lock broadcasting, and
 * highlighted P&ID PNG rendering for LAN guests (Audit-3 H2/H3/C4-C6).
 */
export function useLanShare({
  study,
  node,
  pidEntry,
  entriesRef,
  receive,
  onRemotePatch,
  onSelectRemoteScenario,
  onStarted,
}: UseLanShareOptions): LanShareController {
  const [lanShareOpen, setLanShareOpen] = useState(false);
  const [lanStatus, setLanStatus] = useState<LanStatus | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [lanError, setLanError] = useState<string | null>(null);
  const lanRunning = Boolean(lanStatus?.running);

  const applyLanStatus = useCallback((next: LanStatus) => {
    setLanStatus((prev) => {
      if (prev?.seq != null && next.seq != null && next.seq < prev.seq) return prev;
      return next;
    });
  }, []);

  useEffect(() => {
    void lanRoom.status().then(applyLanStatus).catch(() => {});
    const listening = Promise.all([
      lanRoom.onStatus(applyLanStatus),
      lanRoom.onStudyPatch((patch) => {
        receive(patch);
        onRemotePatch();
      }),
      lanRoom.onCommand((cmd) => {
        if (cmd.type === 'selectScenario' && cmd.scenarioId) {
          const map = entriesRef.current;
          const sc = map.get(cmd.scenarioId);
          if (!sc) return;
          const parent = sc.parent ? map.get(sc.parent) : undefined;
          const dev = parent?.kind === 'cause' && parent.parent ? map.get(parent.parent) : parent;
          const nd = dev?.parent ? map.get(dev.parent) : undefined;
          onSelectRemoteScenario({
            nodeId: nd?.kind === 'node' ? nd.id : undefined,
            deviationId: dev?.kind === 'deviation' ? dev.id : undefined,
            scenarioId: sc.id,
          });
        }
      }),
    ]);
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, [applyLanStatus, entriesRef, onRemotePatch, onSelectRemoteScenario, receive]);

  const openLanShare = useCallback(() => {
    setLanError(null);
    setLanShareOpen(true);
  }, []);

  const startLanShare = useCallback(async () => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.start();
      applyLanStatus(next);
      onStarted();
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, [applyLanStatus, onStarted]);

  const stopLanShare = useCallback(async () => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.stop();
      applyLanStatus(next);
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, [applyLanStatus]);

  const setLanControl = useCallback(async (clientId: string | null) => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.setControl(clientId);
      applyLanStatus(next);
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, [applyLanStatus]);

  const kickLanClient = useCallback(async (clientId: string) => {
    setLanBusy(true);
    setLanError(null);
    try {
      const next = await lanRoom.kickClient(clientId);
      applyLanStatus(next);
    } catch (err) {
      setLanError(String(err));
    } finally {
      setLanBusy(false);
    }
  }, [applyLanStatus]);

  const handleScribeCellChange = useCallback(
    (cell: string | null) => {
      if (lanRunning) void lanRoom.setScribeCell(cell);
    },
    [lanRunning],
  );

  // Render active node's highlighted P&ID to PNG for LAN guests when node or markups change (not on keystrokes) (H3).
  useEffect(() => {
    if (!lanRunning || !study || !node) return;
    let cancelled = false;
    void import('../pid-render')
      .then(({ renderNodePidDataUrl }) => renderNodePidDataUrl(study.entries, node.id))
      .then((rendered) => {
        if (cancelled) return;
        void lanRoom.pushPidImage(rendered?.name ?? null, rendered?.dataUrl ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lanRunning, study?.path, node?.id, pidEntry]);

  return {
    lanShareOpen,
    setLanShareOpen,
    lanStatus,
    lanBusy,
    lanError,
    lanRunning,
    openLanShare,
    startLanShare,
    stopLanShare,
    setLanControl,
    kickLanClient,
    handleScribeCellChange,
  };
}

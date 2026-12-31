import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { api, lanRoom, room } from '../api';
import { NOTHING, recorded } from '../lookback';
import type { Entries, Entry, Index, RoomData, RoomViewMode } from '../model';
import { discussing, normalizeSelectedFieldId, parseLiveEdit } from '../projector';

export type TypingRef = MutableRefObject<{ scenario: string | null; cell: string | null; text: string }>;

const VIEW_LABELS: Record<string, string> = {
  projects: 'Projects',
  hazop: 'HAZOP',
  lopa: 'LOPA',
  pid: 'P&ID Studio',
  checklists: 'Checklists',
  bowtie: 'BowTie',
  methodologies: 'Methods',
  registers: 'Registers',
  revalidation: 'Revalidation',
  cmms: 'CMMS',
  quality: 'Quality',
  report: 'Report',
  setup: 'Study setup',
};

export interface UseRoomSyncOptions {
  study: { title: string; entries: Entries } | null;
  index: Index;
  node: Entry | undefined;
  deviation: Entry | undefined;
  activeScenarioId: string | null;
  selectedFieldId?: string | null;
  view: string;
  sheetId: string;
  lanRunning: boolean;
  entriesRef: MutableRefObject<Entries>;
  typing: TypingRef;
  run: (work: () => Promise<void>) => void;
}

export interface RoomSyncController {
  roomOpen: boolean;
  roomFrozen: boolean;
  publishRoom: () => void;
  bumpRoom: () => void;
  toggleRoom: () => void;
}

/**
 * Coordinates the native projector Room View window and broadcasts live
 * discussion snapshots + keystroke previews to both Room View and LAN guests.
 */
export function useRoomSync({
  study,
  index,
  node,
  deviation,
  activeScenarioId,
  selectedFieldId = null,
  view,
  sheetId,
  lanRunning,
  entriesRef,
  typing,
  run,
}: UseRoomSyncOptions): RoomSyncController {
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomFrozen, setRoomFrozen] = useState(false);
  const [roomTick, setRoomTick] = useState(0);
  const roomData = useRef<RoomData | null>(null);
  const selectedFieldRef = useRef<string | null>(selectedFieldId);
  selectedFieldRef.current = selectedFieldId;

  const bumpRoom = useCallback(() => setRoomTick((t) => t + 1), []);

  const publishRoom = useCallback(() => {
    if ((roomOpen || lanRunning) && roomData.current) {
      const liveEdit = parseLiveEdit(typing.current.cell, typing.current.text, entriesRef.current);
      const payload: RoomData = {
        ...roomData.current,
        selectedFieldId: normalizeSelectedFieldId(roomData.current.fields, selectedFieldRef.current),
        typing: typing.current.text,
        liveEdit,
      };
      roomData.current = payload;
      if (roomOpen) void room.show(payload);
      if (lanRunning) void lanRoom.pushData(payload);
    }
  }, [entriesRef, lanRunning, roomOpen, typing]);

  useEffect(() => {
    if (!roomOpen && !lanRunning) return;
    const historySnapshot = study ? recorded(study.entries, index) : NOTHING;
    if (roomOpen) void room.showHistory(historySnapshot);
    if (lanRunning) void lanRoom.pushHistory(historySnapshot);
  }, [roomOpen, lanRunning, roomTick, study, index]);

  useEffect(() => {
    if (!roomOpen && !lanRunning) return;
    if (study && node && deviation) {
      const targetScenario = activeScenarioId ?? typing.current.scenario;
      let targetNode = node;
      let targetDev = deviation;
      if (targetScenario) {
        const sc = study.entries.get(targetScenario);
        const parent = sc?.parent ? study.entries.get(sc.parent) : undefined;
        const dev =
          sc?.kind === 'deviation'
            ? sc
            : parent?.kind === 'deviation'
              ? parent
              : parent?.kind === 'cause' && parent.parent
                ? study.entries.get(parent.parent)
                : undefined;
        if (dev?.kind === 'deviation') {
          targetDev = dev;
          const devNode = dev.parent ? study.entries.get(dev.parent) : undefined;
          if (devNode?.kind === 'node') targetNode = devNode;
        }
      }
      const roomView: RoomViewMode =
        view === 'hazop' || view === 'lopa' || view === 'checklists' || view === 'setup' || view === 'pid'
          ? view
          : 'other';
      roomData.current = discussing(study.entries, index, study.title, targetNode, targetDev, targetScenario, {
        activeView: roomView,
        activeViewLabel: VIEW_LABELS[view] ?? view,
        activeSheetId: sheetId,
        selectedFieldId,
      });
      const liveEdit = parseLiveEdit(typing.current.cell, typing.current.text, study.entries);
      const payload: RoomData = { ...roomData.current, typing: typing.current.text, liveEdit };
      roomData.current = payload;
      if (roomOpen) void room.show(payload);
      if (lanRunning) void lanRoom.pushData(payload);
    }
  }, [
    roomOpen,
    lanRunning,
    roomTick,
    study,
    index,
    node,
    deviation,
    activeScenarioId,
    selectedFieldId,
    view,
    sheetId,
    typing,
  ]);

  useEffect(() => {
    const listening = Promise.all([
      room.onReady(() => {
        setRoomOpen(true);
        setRoomTick((t) => t + 1);
      }),
      room.onFrozen(setRoomFrozen),
      room.onClosed(() => {
        setRoomOpen(false);
        setRoomFrozen(false);
      }),
    ]);
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, []);

  const toggleRoom = useCallback(
    () =>
      run(async () => {
        const opened = await api.toggleRoom();
        setRoomOpen(opened);
        if (!opened) setRoomFrozen(false);
      }),
    [run],
  );

  return { roomOpen, roomFrozen, publishRoom, bumpRoom, toggleRoom };
}

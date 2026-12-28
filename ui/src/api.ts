// The only file that talks to the Rust side. Everything else calls these functions.
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { ItemKind, Opened, Patch, Recorded, RoomData } from './model';

export type Action =
  | { do: 'addNode'; name: string; intent: string; deviations: string[] }
  | { do: 'addDeviation'; node: string; name: string }
  | { do: 'addScenario'; deviation: string; after: string | null; cause: string }
  | { do: 'copyScenario'; id: string }
  | { do: 'setText'; id: string; field: 'text' | 'detail'; value: string }
  | { do: 'addItem'; scenario: string; kind: ItemKind; text: string }
  | { do: 'editItem'; link: string; text: string; everywhere: boolean }
  | { do: 'delete'; id: string }
  | { do: 'move'; id: string; by: number };

const filters = [{ name: 'Hazwright study', extensions: ['hazw'] }];

export const api = {
  start: () => invoke<Opened | null>('start'),
  create: (path: string, title: string) => invoke<Opened>('create_study', { path, title }),
  open: (path: string) => invoke<Opened>('open_study', { path }),
  apply: (action: Action) => invoke<Patch>('apply', { action }),
  undo: () => invoke<Patch>('undo'),
  redo: () => invoke<Patch>('redo'),
  saveDraft: (draft: string | null) => invoke<void>('save_draft', { draft }),
  saveCopy: (path: string) => invoke<void>('save_copy', { path }),
  openRoom: () => invoke<void>('open_room'),
  pickNewFile: (suggested: string) => save({ filters, defaultPath: suggested }),
  pickFile: () => open({ filters, multiple: false }),
};

// The two windows talk through events.
export const room = {
  show: (data: RoomData) => emit('room', data),
  onShow: (handle: (data: RoomData) => void) => listen<RoomData>('room', (event) => handle(event.payload)),
  // Sent apart from the line above, so that typing does not resend the whole study.
  showHistory: (history: Recorded[]) => emit('room-history', history),
  onHistory: (handle: (history: Recorded[]) => void) =>
    listen<Recorded[]>('room-history', (event) => handle(event.payload)),
  ready: () => emit('room-ready'),
  onReady: (handle: () => void) => listen('room-ready', handle),
};

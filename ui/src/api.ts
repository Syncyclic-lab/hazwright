// The only file that talks to the Rust side. Everything else calls these functions.
import type { History } from './lookback';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { LopaEdit } from './lopa';
import type { HazopEdit } from './hazop';
import type { ItemKind, Opened, Patch, RoomData } from './model';
import type { MatrixEdit } from './risk';

export type Action =
  | { do: 'addNode'; name: string; intent: string; deviations: string[] }
  | { do: 'addDeviation'; node: string; name: string }
  | { do: 'addScenario'; deviation: string; after: string | null; cause: string }
  | { do: 'copyScenario'; id: string }
  | { do: 'setText'; id: string; field: 'text' | 'detail'; value: string }
  | { do: 'setValues'; id: string; values: Record<string, string> }
  | { do: 'matrix'; edit: MatrixEdit }
  | { do: 'addLopa'; from: string | null }
  | { do: 'copyLopa'; id: string }
  | { do: 'addLopaRow'; lopa: string; kind: 'layer' | 'modifier'; name: string; values: Record<string, string> }
  | { do: 'lopa'; edit: LopaEdit }
  | { do: 'hazop'; edit: HazopEdit }
  | { do: 'useSetup'; json: string }
  | { do: 'addItem'; scenario: string; kind: ItemKind; text: string }
  | { do: 'editItem'; link: string; text: string; everywhere: boolean }
  | { do: 'delete'; id: string }
  | { do: 'move'; id: string; by: number };

const filters = [{ name: 'Hazwright study', extensions: ['hazw'] }];
const setupFilters = [{ name: 'Hazwright setup', extensions: ['hazsetup'] }];
const matrixFilters = [{ name: 'Hazwright risk matrix', extensions: ['hazmatrix'] }];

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
  exportMatrix: (path: string) => invoke<void>('export_matrix', { path }),
  importMatrix: (path: string) => invoke<Patch>('import_matrix', { path }),
  pickNewMatrixFile: (suggested: string) => save({ filters: matrixFilters, defaultPath: suggested }),
  pickMatrixFile: () => open({ filters: matrixFilters, multiple: false }),
  pickNewFile: (suggested: string) => save({ filters, defaultPath: suggested }),
  pickFile: () => open({ filters, multiple: false }),
  /** Writes the study's settings, and none of its words, to a setup file. */
  saveSetup: (path: string) => invoke<void>('save_setup', { path }),
  readSetup: (path: string) => invoke<string>('read_setup', { path }),
  pickNewSetupFile: () => save({ filters: setupFilters, defaultPath: 'Our setup.hazsetup' }),
  pickSetupFile: () => open({ filters: setupFilters, multiple: false }),
  /** Asks Windows for the Mica backdrop. False where there is none, such as Windows 10. */
  backdrop: () => invoke<boolean>('backdrop'),
};

// The two windows talk through events.
export const room = {
  show: (data: RoomData) => emit('room', data),
  onShow: (handle: (data: RoomData) => void) => listen<RoomData>('room', (event) => handle(event.payload)),
  // Sent apart from the line above, so that typing does not resend the whole study.
  showHistory: (history: History) => emit('room-history', history),
  onHistory: (handle: (history: History) => void) => listen<History>('room-history', (event) => handle(event.payload)),
  ready: () => emit('room-ready'),
  onReady: (handle: () => void) => listen('room-ready', handle),
  onClosed: (handle: () => void) => listen('room-closed', handle), // sent by main.rs
  // Freeze: the scribe's window asks, the projector window says how it stands.
  toggleFreeze: () => emit('room-freeze'),
  onToggleFreeze: (handle: () => void) => listen('room-freeze', handle),
  frozen: (frozen: boolean) => emit('room-frozen', frozen),
  onFrozen: (handle: (frozen: boolean) => void) => listen<boolean>('room-frozen', (event) => handle(event.payload)),
};

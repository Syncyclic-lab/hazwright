// The only file that talks to the Rust side. Everything else calls these functions.
import type { History } from './lookback';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { LopaEdit } from './lopa';
import type { GovernanceEdit } from './governance';
import type { HazopEdit } from './hazop';
import { IMPORT_FILES, type ImportPlan, type Preview } from './import';
import type { ItemKind, Opened, Patch, RoomData } from './model';
import type { ReportEdit } from './report';
import type { StudyRecord } from './revalidation';
import type { MatrixEdit } from './risk';
import { addTemplate, hasWords, noteOpened, noteTyping } from './recent';

export type ScenarioItemInput = {
  kind: ItemKind;
  text: string;
  values?: Record<string, string>;
  /** Ids the item and its link had before a cut. Used only for what the paste creates, and only if nothing has them now. */
  id?: string;
  linkId?: string;
};

/** One more consequence of a cause: its wording, its own values (ratings, right-hand columns) and links. */
export type ConsequenceInput = {
  consequence?: string;
  values?: Record<string, string>;
  items?: ScenarioItemInput[];
};

/** A consequence pasted with its cause. `id` is the one it had before a cut, reused only if nothing has it now. */
export type PastedConsequenceInput = ConsequenceInput & { id?: string };

export type Action =
  | { do: 'addNode'; name: string; intent: string; deviations: string[] }
  | { do: 'addDeviation'; node: string; name: string }
  | {
      /** A new cause (after the cause `after`, or after the cause of scenario `after`) and its first consequence. */
      do: 'addScenario';
      deviation: string;
      after: string | null;
      cause: string;
      consequence?: string;
      /** Values of the first consequence (scenario). */
      values?: Record<string, string>;
      items?: ScenarioItemInput[];
      /** Cause-side values, kept on the cause record. */
      causeValues?: Record<string, string>;
      /** Further consequences of the same new cause, in order, in the same step. */
      more?: PastedConsequenceInput[];
      /** Ids the cause and its first scenario had before a cut, reused only if nothing has them now. */
      causeId?: string;
      scenarioId?: string;
    }
  | ({ do: 'addConsequence'; cause: string; after?: string | null } & ConsequenceInput)
  | { do: 'copyScenario'; id: string }
  | { do: 'copyScenarioTo'; id: string; targetCause: string; after?: string | null }
  | { do: 'copyCause'; id: string }
  | { do: 'mergeCauses'; into: string; from: string[] }
  | { do: 'setText'; id: string; field: 'text' | 'detail'; value: string }
  | { do: 'setValues'; id: string; values: Record<string, string> }
  | { do: 'matrix'; edit: MatrixEdit }
  | { do: 'addLopa'; from: string | null }
  | { do: 'copyLopa'; id: string }
  | { do: 'addLopaRow'; lopa: string; kind: 'layer' | 'modifier'; name: string; values: Record<string, string> }
  | { do: 'lopa'; edit: LopaEdit }
  | { do: 'hazop'; edit: HazopEdit }
  | { do: 'report'; edit: ReportEdit }
  | { do: 'governance'; edit: GovernanceEdit }
  | {
      do: 'setSection';
      section:
        | 'project'
        | 'pid'
        | 'checklists'
        | 'bowties'
        | 'methodologies'
        | 'sessions'
        | 'revalidation'
        | 'attachments'
        | 'quality'
        | 'appearance'
        | 'prep';
      json: string;
    }
  | { do: 'batch'; label: string; actions: Action[] }
  | { do: 'useSetup'; json: string }
  /** `values` go on a newly created item only; one that already exists keeps its own. */
  | { do: 'addItem'; scenario: string; kind: ItemKind; text: string; values?: Record<string, string> }
  | { do: 'editItem'; link: string; text: string; everywhere: boolean }
  | { do: 'delete'; id: string }
  | { do: 'move'; id: string; by: number }
  | { do: 'moveConsequence'; id: string; targetCause: string; position: number };

const filters = [{ name: 'Hazwright study', extensions: ['hazw'] }];
const setupFilters = [{ name: 'Hazwright setup', extensions: ['hazsetup'] }];
const matrixFilters = [{ name: 'Hazwright risk matrix', extensions: ['hazmatrix'] }];

const isTauriRuntime = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const browserPidAssets = new Map<string, Uint8Array>();
const browserSecrets = new Map<string, string>();

// The start screen marks a study that holds typing which was never finished.
const opened = (study: Opened) => {
  noteOpened(study.path, hasWords(study.draft));
  return study;
};

export const api = {
  start: () => invoke<Opened | null>('start').then((study) => study && opened(study)),
  /** `setup` is the text of a setup file to start from. */
  create: (path: string, title: string, setup: string | null = null, passphrase: string | null = null) =>
    invoke<Opened>('create_study', { path, title, setup, passphrase }).then(opened),
  open: (path: string, passphrase: string | null = null) =>
    invoke<Opened>('open_study', { path, passphrase }).then(opened),
  apply: (action: Action) =>
    invoke<Patch>('apply', { action }).then((patch) => {
      noteTyping(false); // saving clears the safety copy
      return patch;
    }),
  undo: () => invoke<Patch>('undo'),
  redo: () => invoke<Patch>('redo'),
  clearHistory: () => invoke<Opened>('clear_history').then(opened),
  saveDraft: (draft: string | null) => invoke<void>('save_draft', { draft }).then(() => noteTyping(hasWords(draft))),
  saveCopy: (path: string) => invoke<void>('save_copy', { path }),
  encryptCopy: (path: string, passphrase: string) => invoke<void>('encrypt_copy', { path, passphrase }),
  recoverDamagedCopy: (source: string, target: string, passphrase?: string) =>
    invoke<void>('recover_damaged_copy', { source, target, passphrase: passphrase ?? null }),
  openRoom: () => invoke<void>('open_room'),
  toggleRoom: () => invoke<boolean>('toggle_room'),
  setRoomFullscreen: async (fullscreen: boolean): Promise<boolean> => {
    if (!isTauriRuntime()) {
      if (fullscreen) {
        await document.documentElement.requestFullscreen?.().catch(() => {});
      } else if (document.fullscreenElement) {
        await document.exitFullscreen?.().catch(() => {});
      }
      return Boolean(document.fullscreenElement);
    }
    return invoke<boolean>('set_room_fullscreen', { fullscreen });
  },
  getRoomFullscreen: async (): Promise<boolean> => {
    if (!isTauriRuntime()) return Boolean(document.fullscreenElement);
    return invoke<boolean>('get_room_fullscreen');
  },
  pickReportFile: (suggested: string) =>
    save({ filters: [{ name: 'PDF', extensions: ['pdf'] }], defaultPath: suggested }),
  /** The bytes go as they are; the file name travels beside them. */
  savePdf: (path: string, bytes: Uint8Array) =>
    invoke<void>('save_pdf', bytes, { headers: { path: encodeURIComponent(path) } }),
  pickExportFile: (suggested: string, label: string, extension: string) =>
    save({ filters: [{ name: label, extensions: [extension] }], defaultPath: suggested }),
  saveBytes: (path: string, bytes: Uint8Array) =>
    invoke<void>('save_bytes', bytes, { headers: { path: encodeURIComponent(path) } }),
  pickPdfFiles: (): Promise<string[] | null> => {
    if (!isTauriRuntime()) return Promise.resolve(null);
    return invoke<string[] | null>('pick_pdf_files');
  },
  readBinaryFile: (path: string) =>
    invoke<ArrayBuffer>('read_binary_file', { path }).then((buf) => new Uint8Array(buf)),
  /** Saves a P&ID PDF asset into the study's `pid_asset` table (or in-memory in browser mode). */
  savePidAsset: async (id: string, name: string, bytes: Uint8Array): Promise<void> => {
    if (!isTauriRuntime()) {
      browserPidAssets.set(id, new Uint8Array(bytes));
      return;
    }
    await invoke<void>('save_pid_asset', { id, name, bytes: Array.from(bytes) });
  },
  /** Loads a P&ID PDF asset from the study's `pid_asset` table (or in-memory in browser mode). */
  loadPidAsset: async (id: string): Promise<Uint8Array | null> => {
    if (!isTauriRuntime()) {
      const hit = browserPidAssets.get(id);
      return hit ? new Uint8Array(hit) : null;
    }
    const res = await invoke<ArrayBuffer | number[] | Uint8Array | null>('load_pid_asset', { id });
    if (res == null) return null;
    if (res instanceof Uint8Array) return res;
    if (res instanceof ArrayBuffer) return new Uint8Array(res);
    return new Uint8Array(res);
  },
  /** Deletes a P&ID PDF asset from the study's `pid_asset` table (or in-memory in browser mode). */
  deletePidAsset: async (id: string): Promise<void> => {
    if (!isTauriRuntime()) {
      browserPidAssets.delete(id);
      return;
    }
    await invoke<void>('delete_pid_asset', { id });
  },
  /** Reads an OS-backed secret (in-memory only in browser mode; never touches localStorage). */
  secretGet: async (key: string): Promise<string | null> => {
    if (!isTauriRuntime()) return browserSecrets.get(key) ?? null;
    return invoke<string | null>('secret_get', { key });
  },
  /** Stores an OS-backed secret (in-memory only in browser mode; never touches localStorage). */
  secretSet: async (key: string, value: string): Promise<void> => {
    if (!isTauriRuntime()) {
      browserSecrets.set(key, value);
      return;
    }
    await invoke<void>('secret_set', { key, value });
  },
  /** Deletes an OS-backed secret (in-memory only in browser mode). */
  secretDelete: async (key: string): Promise<void> => {
    if (!isTauriRuntime()) {
      browserSecrets.delete(key);
      return;
    }
    await invoke<void>('secret_delete', { key });
  },
  aiRequest: (request: {
    url: string;
    method: 'POST' | 'PUT' | 'PATCH';
    headers: Record<string, string>;
    body: string;
  }) => invoke<{ status: number; ok: boolean; body: string }>('ai_request', { request }),
  exportMatrix: (path: string) => invoke<void>('export_matrix', { path }),
  importMatrix: (path: string) => invoke<Patch>('import_matrix', { path }),
  pickNewMatrixFile: (suggested: string) => save({ filters: matrixFilters, defaultPath: suggested }),
  pickMatrixFile: () => open({ filters: matrixFilters, multiple: false }),
  pickNewFile: (suggested: string) => save({ filters, defaultPath: suggested }),
  pickFile: () => open({ filters, multiple: false }),
  /** Picks a prior `.hazw` study file for 5-year revalidation diffing (returns null in browser). */
  pickHazwFile: (): Promise<string | null> => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return Promise.resolve(null);
    }
    return invoke<string | null>('pick_hazw_file');
  },
  /** Reads all study records from a `.hazw` file without replacing the open study. */
  readStudyRecords: (path: string, passphrase?: string): Promise<StudyRecord[]> => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return Promise.reject(
        new Error(
          'Reading .hazw files directly is only available in the Hazwright desktop app. Use "Upload JSON Snapshot" in the browser.',
        ),
      );
    }
    return invoke<StudyRecord[]>('read_study_records', { path, passphrase: passphrase ?? null });
  },
  /** Writes the study's settings, and none of its words, to a setup file. */
  /** A saved setup also joins the templates on the start screen. */
  saveSetup: (path: string) => invoke<void>('save_setup', { path }).then(() => addTemplate(path)),
  readSetup: (path: string) => invoke<string>('read_setup', { path }),
  pickNewSetupFile: () => save({ filters: setupFilters, defaultPath: 'Our setup.hazsetup' }),
  pickSetupFile: () => open({ filters: setupFilters, multiple: false }),
  /** Asks Windows for the Mica backdrop. False where there is none, such as Windows 10. */
  backdrop: () => invoke<boolean>('backdrop'),
  /** A standard HAZOP and LOPA template (see standard.ts), as the text of a setup file. */
  standardSetup: (hazop: string, lopa: string) => invoke<string>('standard_setup', { hazop, lopa }),
  missingFiles: (paths: string[]) => invoke<string[]>('missing_files', { paths }),
  version: () => getVersion(),
  pickImportFile: () => open({ filters: IMPORT_FILES, multiple: false }),
  /** `setup` is the text of the setup the new study starts from. No plan means guess one. */
  importPreview: (source: string, plan: ImportPlan | null, setup: string) =>
    invoke<Preview>('import_preview', { source, plan, setup }),
  importCreate: (source: string, plan: ImportPlan, setup: string, path: string, title: string) =>
    invoke<Opened>('import_create', { source, plan, setup, path, title }).then(opened),
  /** Files dragged from Windows onto this window. `over` says whether one is above it now. */
  onFileDrop: (over: (is: boolean) => void, dropped: (paths: string[]) => void) =>
    getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter') over(payload.paths.length > 0);
      if (payload.type === 'leave') over(false);
      if (payload.type === 'drop') {
        over(false);
        if (payload.paths.length) dropped(payload.paths);
      }
    }),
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

export type LanClientInfo = {
  clientId: string;
  name: string;
  connectedAtMs: number;
  hasControl: boolean;
};

export type LanCellLock = {
  cellKey: string;
  clientId: string;
  name: string;
};

export type LanStatus = {
  seq?: number;
  running: boolean;
  port: number | null;
  lanUrl: string | null;
  localUrl: string | null;
  pin: string | null;
  controlGranted: boolean;
  controlClientId: string | null;
  scribeCell: string | null;
  clients: LanClientInfo[];
  locks: LanCellLock[];
};

export type LanRoomCommand =
  | { type: 'layout'; layout: string }
  | { type: 'selectScenario'; scenarioId: string };

const EMPTY_LAN_STATUS: LanStatus = {
  running: false,
  port: null,
  lanUrl: null,
  localUrl: null,
  pin: null,
  controlGranted: false,
  controlClientId: null,
  scribeCell: null,
  clients: [],
  locks: [],
};

export const lanRoom = {
  start: (): Promise<LanStatus> =>
    isTauriRuntime() ? invoke<LanStatus>('lan_room_start') : Promise.reject(new Error('LAN hosting requires the desktop app.')),
  stop: (): Promise<LanStatus> =>
    isTauriRuntime() ? invoke<LanStatus>('lan_room_stop') : Promise.resolve(EMPTY_LAN_STATUS),
  status: (): Promise<LanStatus> =>
    isTauriRuntime() ? invoke<LanStatus>('lan_room_status') : Promise.resolve(EMPTY_LAN_STATUS),
  setControl: (clientId: string | null): Promise<LanStatus> =>
    isTauriRuntime() ? invoke<LanStatus>('lan_room_set_control', { clientId }) : Promise.resolve(EMPTY_LAN_STATUS),
  kickClient: (clientId: string): Promise<LanStatus> =>
    isTauriRuntime() ? invoke<LanStatus>('lan_room_kick_client', { clientId }) : Promise.resolve(EMPTY_LAN_STATUS),
  setScribeCell: (cell: string | null): Promise<LanStatus> =>
    isTauriRuntime() ? invoke<LanStatus>('lan_room_set_scribe_cell', { cell }) : Promise.resolve(EMPTY_LAN_STATUS),
  pushData: (data: RoomData): Promise<void> => {
    if (!isTauriRuntime()) return Promise.resolve();
    // Strip heavy embedded PDF bytes before broadcasting over LAN SSE.
    const slim: RoomData = data.pidContext
      ? {
          ...data,
          pidContext: {
            ...data.pidContext,
            documents: data.pidContext.documents.map(({ dataBase64: _b64, ...rest }) => rest),
          },
        }
      : data;
    return invoke<void>('lan_room_push_data', { data: slim });
  },
  pushHistory: (history: History): Promise<void> =>
    isTauriRuntime() ? invoke<void>('lan_room_push_history', { history }) : Promise.resolve(),
  pushPidImage: (name: string | null, dataUrl: string | null): Promise<void> =>
    isTauriRuntime() ? invoke<void>('lan_room_push_pid_image', { name, dataUrl }) : Promise.resolve(),
  onStatus: (handle: (status: LanStatus) => void) =>
    isTauriRuntime() ? listen<LanStatus>('lan-room-status', (event) => handle(event.payload)) : Promise.resolve(() => {}),
  onStudyPatch: (handle: (patch: Patch) => void) =>
    isTauriRuntime() ? listen<Patch>('lan-study-patch', (event) => handle(event.payload)) : Promise.resolve(() => {}),
  onCommand: (handle: (command: LanRoomCommand) => void) =>
    isTauriRuntime() ? listen<LanRoomCommand>('lan-room-command', (event) => handle(event.payload)) : Promise.resolve(() => {}),
};


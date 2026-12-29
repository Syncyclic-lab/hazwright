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
        | 'attachments';
      json: string;
    }
  | { do: 'batch'; label: string; actions: Action[] }
  | { do: 'useSetup'; json: string }
  | { do: 'addItem'; scenario: string; kind: ItemKind; text: string }
  | { do: 'editItem'; link: string; text: string; everywhere: boolean }
  | { do: 'delete'; id: string }
  | { do: 'move'; id: string; by: number };

const filters = [{ name: 'Hazwright study', extensions: ['hazw'] }];
const setupFilters = [{ name: 'Hazwright setup', extensions: ['hazsetup'] }];
const matrixFilters = [{ name: 'Hazwright risk matrix', extensions: ['hazmatrix'] }];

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
  saveDraft: (draft: string | null) => invoke<void>('save_draft', { draft }).then(() => noteTyping(hasWords(draft))),
  saveCopy: (path: string) => invoke<void>('save_copy', { path }),
  encryptCopy: (path: string, passphrase: string) => invoke<void>('encrypt_copy', { path, passphrase }),
  openRoom: () => invoke<void>('open_room'),
  pickReportFile: (suggested: string) =>
    save({ filters: [{ name: 'PDF', extensions: ['pdf'] }], defaultPath: suggested }),
  /** The bytes go as they are; the file name travels beside them. */
  savePdf: (path: string, bytes: Uint8Array) =>
    invoke<void>('save_pdf', bytes, { headers: { path: encodeURIComponent(path) } }),
  pickExportFile: (suggested: string, label: string, extension: string) =>
    save({ filters: [{ name: label, extensions: [extension] }], defaultPath: suggested }),
  saveBytes: (path: string, bytes: Uint8Array) =>
    invoke<void>('save_bytes', bytes, { headers: { path: encodeURIComponent(path) } }),
  pickPdfFiles: () =>
    open({ filters: [{ name: 'PDF drawings', extensions: ['pdf'] }], multiple: true }).then((res) =>
      Array.isArray(res) ? res : res ? [res] : null,
    ),
  readBinaryFile: (path: string) =>
    invoke<ArrayBuffer>('read_binary_file', { path }).then((buf) => new Uint8Array(buf)),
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

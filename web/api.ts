// The phone build's stand-in for ui/src/study/api.ts. The screens call the same
// functions; here they reach the Rust engine running inside the browser.
import type { History } from '../ui/src/room/lookback';
import type * as windows from '../ui/src/study/api';
import type { Opened, Patch, RoomData } from '../ui/src/study/model';
import * as engine from './pkg/hazwright_web';
import wasm from './pkg/hazwright_web_bg.wasm?url';
import { fillSample } from './sample';
import { ask, getState, setState } from './state';
import * as storage from './storage';

export type { Action } from '../ui/src/study/api';

const ready = engine.default({ module_or_path: wasm });
let isOpen = false;

const read = <T>(json: string) => JSON.parse(json) as T;
const apply = (action: windows.Action) => read<Patch>(engine.apply(JSON.stringify(action)));

/** Called after every change, much as the Windows program writes to its file. */
async function keep() {
  try {
    await storage.save(engine.export_bytes());
    setState({ kept: true });
  } catch {
    setState({ kept: false });
  }
}

async function changed<T>(result: T): Promise<T> {
  await keep();
  return result;
}

function createSample(): Opened {
  engine.create_study('Sample gas plant HAZOP');
  fillSample(apply);
  return read<Opened>(engine.load());
}

async function restore(): Promise<Opened | null> {
  try {
    const bytes = await storage.load();
    return bytes ? read<Opened>(engine.restore_study(bytes)) : null;
  } catch {
    setState({ kept: false });
    return null;
  }
}

export const api: (typeof windows)['api'] = {
  start: async () => {
    await ready;
    if (isOpen) return read<Opened>(engine.load());
    const opened = (await restore()) ?? (await changed(createSample()));
    isOpen = true;
    return opened;
  },
  create: async (_path, title, _setup = null, _passphrase = null) => changed(read<Opened>(engine.create_study(title))),
  // There are no files to choose from here, so "open" always means the sample study.
  // Picking a file loads the sample afresh; the start screen's list goes back to what is here.
  open: async (path, _passphrase = null) =>
    path === 'sample.hazw' ? changed(createSample()) : read<Opened>(engine.load()),
  apply: async (action) => changed(apply(action)),
  undo: async () => changed(read<Patch>(engine.undo())),
  redo: async () => changed(read<Patch>(engine.redo())),
  saveDraft: async (draft) => changed(engine.save_draft(draft)),
  saveCopy: async () => {},
  encryptCopy: async () => {
    throw 'Password protected studies work only in the Windows program.';
  },
  openRoom: async () => setState({ roomOpen: true }),
  toggleRoom: async () => {
    const next = !getState().roomOpen;
    setState({ roomOpen: next });
    return next;
  },
  setRoomFullscreen: async (fullscreen: boolean) => {
    if (fullscreen) {
      await document.documentElement.requestFullscreen?.().catch(() => {});
    } else if (document.fullscreenElement) {
      await document.exitFullscreen?.().catch(() => {});
    }
    return Boolean(document.fullscreenElement);
  },
  getRoomFullscreen: async () => Boolean(document.fullscreenElement),
  pickReportFile: async (suggested) => suggested,
  pickExportFile: async (suggested) => suggested,
  // A browser downloads it.
  savePdf: async (name, bytes) => {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/pdf' }));
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  saveBytes: async (name, bytes) => {
    const lower = name.toLowerCase();
    const type = lower.endsWith('.xlsx')
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : lower.endsWith('.docx')
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : lower.endsWith('.pdf')
          ? 'application/pdf'
          : lower.endsWith('.svg')
            ? 'image/svg+xml'
            : lower.endsWith('.csv')
              ? 'text/csv'
              : lower.endsWith('.hazcheck') || lower.endsWith('.hazmethod')
                ? 'application/json'
                : 'application/octet-stream';
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type }));
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  pickPdfFiles: async () => null,
  readBinaryFile: async () => {
    throw 'Reading local PDF files by path works only in the Windows program.';
  },
  aiRequest: async (request) => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });
    return { status: response.status, ok: response.ok, body: await response.text() };
  },
  exportMatrix: async () => {},
  importMatrix: async () => {
    throw 'Matrix files work only in the Windows program.';
  },
  pickNewMatrixFile: async () => {
    throw 'Matrix files work only in the Windows program.';
  },
  pickMatrixFile: async () => {
    throw 'Matrix files work only in the Windows program.';
  },
  pickImportFile: async () => {
    throw 'Importing works only in the Windows program.';
  },
  importPreview: async () => {
    throw 'Importing works only in the Windows program.';
  },
  importCreate: async () => {
    throw 'Importing works only in the Windows program.';
  },
  pickNewFile: async (suggested) => {
    // Every other name offered is for a copy. A new study can have any name.
    if (/ (export|password protected|recovered|update)\.hazw$/.test(suggested)) {
      throw 'Saving a copy to a file works only in the Windows program.';
    }
    const name = await ask('Name the new study. It replaces the one kept on this phone.', suggested.replace(/\.hazw$/, ''));
    return name?.trim() ? `${name.trim()}.hazw` : null;
  },
  saveSetup: async () => {},
  readSetup: async () => '',
  pickNewSetupFile: async () => {
    throw 'Setup files work only in the Windows program.';
  },
  pickSetupFile: async () => {
    throw 'Setup files work only in the Windows program.';
  },
  backdrop: async () => false,
  standardSetup: async () => '', // the phone build always starts with the standard setup
  missingFiles: async () => [],
  version: async () => '',
  onFileDrop: async () => () => {}, // a phone has no files to drag in
  pickFile: async () => {
    const answer = await ask('Load the sample study again? It replaces the study kept on this phone.');
    return answer === null ? null : 'sample.hazw';
  },
};

// The Windows program has two windows that talk through events. Here both are on one page.
const shown = new Set<(data: RoomData) => void>();
const asked = new Set<() => void>();
const looked = new Set<(history: History) => void>();
const freezes = new Set<() => void>();
const froze = new Set<(frozen: boolean) => void>();

function listen<T>(list: Set<T>, handle: T) {
  list.add(handle);
  return Promise.resolve(() => void list.delete(handle));
}

export const room: (typeof windows)['room'] = {
  show: async (data) => shown.forEach((handle) => handle(data)),
  onShow: (handle) => listen(shown, handle),
  showHistory: async (history) => looked.forEach((handle) => handle(history)),
  onHistory: (handle) => listen(looked, handle),
  ready: async () => asked.forEach((handle) => handle()),
  onReady: (handle) => listen(asked, handle),
  onClosed: () => Promise.resolve(() => {}), // the phone's Room view is part of the same page
  toggleFreeze: async () => freezes.forEach((handle) => handle()),
  onToggleFreeze: (handle) => listen(freezes, handle),
  frozen: async (frozen) => froze.forEach((handle) => handle(frozen)),
  onFrozen: (handle) => listen(froze, handle),
};

// Holds the screen's copy of the study, sends each action to Rust,
// and applies the small patch that comes back.
import { Menu } from './Menu';
import { recorded, NOTHING } from './lookback';
import { useDensity } from './density';
import { StatusBar } from './StatusBar';
import { Button, Message } from './ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, room, type Action } from './api';
import { Commands, type Command } from './Commands';
import { Lopa } from './LopaScreen';
import { formatNumber, summarize } from './lopa';
import { lopaPills } from './row';
import { setupOf } from './hazop';
import {
  applyPatch,
  buildIndex,
  DEFAULT_DEVIATIONS,
  toEntries,
  type Draft,
  type Entries,
  type Entry,
  type Opened,
  type Patch,
  type RoomData,
} from './model';
import { matrixOf } from './risk';
import { discussing } from './projector';
import { latestEvery, replaces, typedText } from './saving';
import { ReportScreen } from './ReportScreen';
import { Setup, TABS } from './Setup';
import { Sheet, type Edits } from './Sheet';
import { StudyTree } from './StudyTree';
import { Welcome } from './Welcome';
import { NewStudy } from './NewStudy';
import { Import } from './ImportScreen';
import { withNumbers, type StartFrom } from './standard';
import { DropHint, useFileDrop } from './drop';
import { addTemplate, remember, sortDropped, tally } from './recent';

/** The keys a scribe needs most. Ctrl+K lists everything else. */
const KEY_HELP = [
  ['Enter', 'Save and move on'],
  ['Ctrl+Enter', 'New cause'],
  ['Down, then Enter', 'Reuse wording'],
  ['Ctrl+Z, Ctrl+Y', 'Undo, redo'],
  ['Ctrl+D', 'Copy cause'],
  ['Ctrl+E', 'Shared words: all rows or one'],
  ['Ctrl+Shift+D', 'Row spacing'],
  ['Ctrl+Shift+P', 'Freeze Room view'],
  ['Ctrl+K', 'Any command'],
];

type Study = { path: string; title: string; entries: Entries; undo: string | null; redo: string | null };
/** Words that could not be saved, kept until they are, or until the person discards them. */
type Unsaved = { action: Action; words: string; reason: string };

/** Which screen is showing. */
type View = 'hazop' | 'lopa' | 'report' | 'setup';

export function App() {
  const [study, setStudy] = useState<Study | null>(null);
  const [view, setView] = useState<View>('hazop');
  const [sheetId, setSheetId] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [deviationId, setDeviationId] = useState('');
  const [restored, setRestored] = useState<Draft | null>(null);
  const [commandsOpen, setCommandsOpen] = useState(false);
  /** True while the New study dialog asks what the study starts from. */
  const [choosing, setChoosing] = useState(false);
  const [importing, setImporting] = useState(false);
  /** The Study setup tab to start on, when a command names one. */
  const [setupTab, setSetupTab] = useState<string>();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [unsaved, setUnsaved] = useState<Unsaved[]>([]);
  const [density, switchDensity] = useDensity();
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomFrozen, setRoomFrozen] = useState(false);

  const index = useMemo(() => buildIndex(study?.entries ?? new Map()), [study?.entries]);
  const node = index.nodes.find((n) => n.id === nodeId) ?? index.nodes[0];
  const deviations = node ? index.childrenOf(node.id) : [];
  const deviation = deviations.find((d) => d.id === deviationId) ?? deviations[0];

  // Actions run one at a time and in the order they were made.
  const queue = useRef(Promise.resolve());
  const focusNext = useRef<string | null>(null);
  const typing = useRef<{ scenario: string | null; text: string }>({ scenario: null, text: '' });
  /** Set when something needs an answer before the study may be closed. */
  const stayOpen = useRef(false);
  const roomData = useRef<RoomData | null>(null);

  const run = useCallback((work: () => Promise<void>) => {
    queue.current = queue.current.then(work).catch((reason) => setError(String(reason)));
  }, []);

  // The safety copy of what is being typed: at most a quarter of a second behind.
  const draftCopy = useMemo(
    () => latestEvery(250, (draft: Draft) => run(() => api.saveDraft(JSON.stringify(draft)))),
    [run],
  );

  const receive = useCallback((patch: Patch) => {
    setError('');
    setStudy((s) => s && { ...s, entries: applyPatch(s.entries, patch), undo: patch.undo, redo: patch.redo });
  }, []);

  const send = useCallback(
    (action: Action, after?: (patch: Patch) => void) => {
      setRestored(null);
      draftCopy.cancel(); // the action itself stores these words
      run(async () => {
        const stillUnsaved = (list: Unsaved[]) => list.filter((u) => !replaces(action, u.action));
        let patch: Patch;
        try {
          patch = await api.apply(action);
        } catch (reason) {
          const words = typedText(action);
          if (words === null) throw reason;
          stayOpen.current = true;
          setUnsaved((list) => [...stillUnsaved(list), { action, words, reason: String(reason) }]);
          return;
        }
        setUnsaved(stillUnsaved);
        receive(patch);
        after?.(patch);
      });
    },
    [draftCopy, receive, run],
  );

  const show = useCallback((opened: Opened) => {
    const entries = toEntries(opened.records);
    let draft: Draft | null = null;
    try {
      draft = opened.draft ? (JSON.parse(opened.draft) as Draft) : null;
    } catch {
      draft = null; // a damaged safety copy must never stop the study from opening
    }
    const where = draft ? entries.get(draft.deviation) : undefined;
    setError(''); // an earlier attempt to open something may have failed
    setStudy({ path: opened.path, title: opened.title, entries, undo: opened.undo, redo: opened.redo });
    setNodeId(where?.parent ?? '');
    setDeviationId(where?.id ?? '');
    setRestored(where ? draft : null);
    setView(where?.kind === 'lopa' ? 'lopa' : 'hazop');
    setSheetId(where?.kind === 'lopa' ? where.id : '');
    const recovered =
      where && draft?.text ? `Recovered what you were typing: “${draft.text}”. Press Enter to keep it.` : '';
    setNote([opened.notice, recovered].filter(Boolean).join(' '));
    // Start where the scribe left off, or ready to type the first cause.
    const first = [...entries.values()].filter((e) => e.kind === 'node').sort((a, b) => a.position - b.position)[0];
    const firstDeviation = [...entries.values()]
      .filter((e) => e.parent === first?.id)
      .sort((a, b) => a.position - b.position)[0];
    focusNext.current = where && draft ? draft.cell : firstDeviation ? `add:cause:${firstDeviation.id}` : null;
  }, []);

  useEffect(() => {
    run(async () => {
      const opened = await api.start();
      if (opened) show(opened);
    });
  }, [run, show]);

  // Put the cursor where the last action asked for it, once that cell is on screen.
  useEffect(() => {
    if (!focusNext.current) return;
    const cell = document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(focusNext.current)}"]`);
    if (cell) {
      cell.focus();
      focusNext.current = null;
    }
  });

  // Keeps this study at the top of the start screen's list, with its latest counts.
  useEffect(() => {
    if (study) remember(study.path, tally(study.entries, index));
  }, [study?.path, index]);

  // ---- the projector window ----
  const publishRoom = useCallback(() => {
    if (roomData.current) room.show({ ...roomData.current, typing: typing.current.text });
  }, []);

  useEffect(() => {
    if (!study || !node || !deviation) return;
    roomData.current = discussing(study.entries, index, study.title, node, deviation, typing.current.scenario);
    publishRoom();
  });

  const soFar = useMemo(() => (study ? recorded(study.entries, index) : NOTHING), [study?.entries, index]);
  useEffect(() => void room.showHistory(soFar), [soFar]);

  useEffect(() => {
    const listening = room.onReady(() => {
      setRoomOpen(true);
      room.showHistory(soFar);
      publishRoom();
    });
    return () => void listening.then((stop) => stop());
  }, [publishRoom, soFar]);

  useEffect(() => {
    const listening = Promise.all([
      room.onFrozen(setRoomFrozen),
      room.onClosed(() => {
        setRoomOpen(false);
        setRoomFrozen(false);
      }),
    ]);
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, []);

  // ---- actions ----
  /** Saves the cell being typed in, so that shortcuts act on what is visible. */
  const flush = () => {
    const active = document.activeElement as HTMLElement | null;
    const cell = active?.dataset.cell ?? null;
    const scenario = active?.closest<HTMLElement>('[data-scenario]')?.dataset.scenario ?? null;
    active?.blur();
    return { cell, scenario };
  };

  const goDeviation = (id: string, inNode?: string) => {
    flush();
    setView('hazop');
    if (inNode) setNodeId(inNode);
    setDeviationId(id);
    setRestored(null);
    typing.current = { scenario: null, text: '' };
    focusNext.current = `add:cause:${id}`;
  };

  const goNode = (id: string) => goDeviation(index.childrenOf(id)[0]?.id ?? '', id);

  const created = (patch: Patch, kind: Entry['kind']) =>
    patch.changes.find((c) => !c.before && c.after?.kind === kind)?.after;

  const goView = (next: View) => {
    flush();
    setRestored(null);
    setView(next);
  };

  const newLopa = () => {
    goView('lopa');
    send({ do: 'addLopa', from: null }, (patch) => {
      const added = created(patch, 'lopa');
      if (!added) return;
      setSheetId(added.id);
      focusNext.current = `${added.id}:text`;
    });
  };

  /** The cause's LOPA sheet. A new one starts from the cause, so nothing is typed twice. */
  const lopaFrom = (cause: string) => {
    const existing = study && lopaPills(summarize(study.entries, index)).get(cause)?.sheet;
    goView('lopa');
    if (existing) return setSheetId(existing);
    send({ do: 'addLopa', from: cause }, (patch) => {
      const added = created(patch, 'lopa');
      if (added) setSheetId(added.id);
    });
  };

  const setup = setupOf(study?.entries ?? new Map());

  /** Adds a node with the deviations of its type. The header button uses the first type. */
  const newNode = (typeId?: string) => {
    flush();
    setView('hazop');
    const name = `Node ${index.nodes.length + 1}`;
    const type = setup.nodeTypes.find((t) => t.id === typeId) ?? setup.nodeTypes[0];
    const deviations = type?.deviations ?? DEFAULT_DEVIATIONS;
    send({ do: 'addNode', name, intent: '', deviations }, (patch) => {
      const added = created(patch, 'node');
      if (!added) return;
      setNodeId(added.id);
      setDeviationId('');
      focusNext.current = `${added.id}:text`;
    });
  };

  const newCause = (in_: string, after: string | null, cause: string, then?: (scenario: string) => string) => {
    send({ do: 'addScenario', deviation: in_, after, cause }, (patch) => {
      const added = created(patch, 'scenario');
      // A typed cause goes on to the next box. A blank row starts at the cause.
      if (added) focusNext.current = then ? then(added.id) : `${added.id}:${cause ? 'detail' : 'text'}`;
    });
  };

  const newDeviation = (nodeId: string, name: string) => {
    flush();
    setView('hazop');
    send({ do: 'addDeviation', node: nodeId, name }, (patch) => {
      const added = created(patch, 'deviation');
      if (!added) return;
      setDeviationId(added.id);
      focusNext.current = `add:cause:${added.id}`;
    });
  };

  const history = (way: 'undo' | 'redo') => {
    const { cell } = flush();
    run(async () => {
      receive(await (way === 'undo' ? api.undo() : api.redo()));
      focusNext.current = cell;
    });
  };

  const onCause = (action: (scenario: string) => Action) => {
    const { cell, scenario } = flush();
    if (scenario) send(action(scenario), () => (focusNext.current = cell));
  };

  const openFile = (path: string) => {
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return; // a save failed: keep the study and the words on screen
    run(async () => show(await api.open(path)));
  };

  const openStudy = () => {
    flush();
    run(async () => {
      const path = await api.pickFile();
      if (path) show(await api.open(path));
    });
  };

  /** Back to the start screen. The study is already saved; words that are not keep it on screen. */
  const closeStudy = () => {
    if (unsaved.length) return; // the "Not saved" notice is on screen
    stayOpen.current = false;
    flush();
    if (stayOpen.current) return;
    run(async () => {
      if (stayOpen.current) return;
      setNote('');
      setError('');
      setStudy(null);
    });
  };

  const importPha = () => {
    if (unsaved.length) return; // the "Not saved" notice is on screen
    flush();
    setImporting(true);
  };

  const imported = (opened: Opened) => {
    setImporting(false);
    show(opened);
    setView('hazop');
  };

  /** Every new study begins by choosing what it starts from. */
  const newStudy = () => {
    flush();
    setChoosing(true);
  };

  const createStudy = (from: StartFrom) => {
    setChoosing(false);
    flush();
    run(async () => {
      // Read first, so that a template which has gone does not cost a file name.
      const setupText = 'file' in from ? await api.readSetup(from.file) : await api.standardSetup(from.hazop, from.lopa);
      const template = withNumbers(setupText, from.numbers);
      const path = await api.pickNewFile('New study.hazw');
      if (!path) return;
      const title = path
        .split(/[\\/]/)
        .pop()!
        .replace(/\.hazw$/i, '');
      const opened = await api.create(path, title, template);
      show(opened);
      setView('hazop');
      // The template's first node type decides which deviations the first node gets.
      const type = setupOf(toEntries(opened.records)).nodeTypes[0];
      const deviations = type?.deviations ?? DEFAULT_DEVIATIONS;
      receive(await api.apply({ do: 'addNode', name: 'Node 1', intent: '', deviations }));
    });
  };

  const saveCopy = () => {
    flush();
    run(async () => {
      const path = await api.pickNewFile(`${study?.title} export.hazw`);
      if (!path) return;
      await api.saveCopy(path);
      setNote(`Study exported to ${path}. It opens in Hazwright on any PC, and leaves out the edit history.`);
    });
  };

  const openRoom = () => run(api.openRoom);

  const openSetup = (tab?: string) => {
    setSetupTab(tab);
    goView('setup');
  };

  const files = {
    saveMatrix: () => {
      flush();
      run(async () => {
        const path = await api.pickNewMatrixFile(`${study?.title} risk matrix.hazmatrix`);
        if (!path) return;
        await api.exportMatrix(path);
        setNote(`Risk matrix saved to ${path}.`);
      });
    },
    loadMatrix: () => {
      flush();
      run(async () => {
        const path = await api.pickMatrixFile();
        if (path) receive(await api.importMatrix(path));
      });
    },
  };

  const edits: Edits = {
    setValues: (id, values) => {
      typing.current = { scenario: id, text: '' }; // the Room view follows the cause being rated
      send({ do: 'setValues', id, values });
    },
    setText: (id, field, value) => send({ do: 'setText', id, field, value }),
    setValue: (id, key, value) => send({ do: 'setValues', id, values: { [key]: value } }),
    addCause: newCause,
    lopa: lopaFrom,
    copy: (id) => {
      flush();
      send({ do: 'copyScenario', id }, (patch) => {
        const added = created(patch, 'scenario');
        if (added) focusNext.current = `${added.id}:text`;
      });
    },
    move: (id, by) => {
      const { cell } = flush();
      // The cursor stays with the work, so the same button can be pressed again.
      send({ do: 'move', id, by }, () => (focusNext.current = cell ?? `${id}:text`));
    },
    remove: (id) => {
      flush();
      send({ do: 'delete', id });
    },
    addItem: (scenario, kind, text) => send({ do: 'addItem', scenario, kind, text }),
    editItem: (link, item, text, everywhere) => {
      if (text !== item.text) send({ do: 'editItem', link: link.id, text, everywhere });
    },
    draft: (cell, text) => {
      if (text === null) {
        draftCopy.cancel();
        return run(() => api.saveDraft(null)); // the typing was cancelled
      }
      if (deviation) draftCopy.push({ deviation: deviation.id, cell, text });
    },
    typing: (scenario, text) => {
      typing.current = { scenario: scenario ?? typing.current.scenario, text };
      publishRoom();
    },
  };

  /** Commands that act on the HAZOP worksheet, so they are only offered while it is on screen. */
  const worksheetCommands: Command[] =
    view === 'hazop'
      ? [
          { name: 'New cause', keys: 'Ctrl+Enter', run: () => deviation && newCause(deviation.id, null, '') },
          { name: 'Copy cause', keys: 'Ctrl+D', run: () => onCause((id) => ({ do: 'copyScenario', id })) },
          { name: 'Delete cause', keys: 'Ctrl+Shift+Delete', run: () => onCause((id) => ({ do: 'delete', id })) },
          { name: 'Move cause up', keys: 'Alt+Up', run: () => onCause((id) => ({ do: 'move', id, by: -1 })) },
          { name: 'Move cause down', keys: 'Alt+Down', run: () => onCause((id) => ({ do: 'move', id, by: 1 })) },
          {
            name: 'New deviation',
            run: () => {
              flush();
              if (node)
                send({ do: 'addDeviation', node: node.id, name: 'New deviation' }, (patch) => {
                  const added = created(patch, 'deviation');
                  if (!added) return;
                  setDeviationId(added.id);
                  focusNext.current = `${added.id}:text`;
                });
            },
          },
          { name: 'Delete this deviation', run: () => deviation && send({ do: 'delete', id: deviation.id }) },
          { name: 'Delete this node', run: () => node && send({ do: 'delete', id: node.id }) },
        ]
      : [];
  const sheets = study ? summarize(study.entries, index) : [];
  const commands: Command[] = study
    ? [
        { group: 'Go to', name: 'Go to HAZOP', run: () => goView('hazop') },
        { group: 'Go to', name: 'Go to LOPA', keys: 'Ctrl+L', run: () => goView('lopa') },
        {
          group: 'Go to',
          name: 'Go to Report',
          keywords: 'pdf export print word template',
          run: () => goView('report'),
        },
        ...index.nodes.map((n): Command => ({
          group: 'Go to',
          name: `Go to node: ${n.text}`,
          run: () => goNode(n.id),
        })),
        ...sheets.map(({ sheet, verdict }, i): Command => {
          const note: Command['note'] =
            verdict.state === 'met'
              ? { text: 'Target met', tone: 'good' }
              : verdict.state === 'short'
                ? { text: `Gap ${formatNumber(verdict.factor)}×`, tone: 'bad' }
                : { text: 'Not finished', tone: 'plain' };
          const run = () => {
            goView('lopa');
            setSheetId(sheet.id);
          };
          return { group: 'Go to', name: `Go to LOPA sheet ${i + 1}: ${sheet.text}`, note, run };
        }),
        ...index.nodes.flatMap((n) =>
          index.childrenOf(n.id).map((d): Command => ({
            group: 'Go to',
            name: `Go to deviation: ${n.text}, ${d.text}`,
            searchOnly: true,
            run: () => goDeviation(d.id, n.id),
          })),
        ),
        ...worksheetCommands.map((c): Command => ({ ...c, group: 'Edit' })),
        { group: 'Edit', name: 'Undo', keys: 'Ctrl+Z', run: () => history('undo') },
        { group: 'Edit', name: 'Redo', keys: 'Ctrl+Y', run: () => history('redo') },
        { group: 'Edit', name: 'New node', run: () => newNode() },
        { group: 'Edit', name: 'New LOPA sheet', run: newLopa },
        { group: 'Workshop and projector', name: 'Open Room view', keywords: 'projector', run: openRoom },
        {
          group: 'Workshop and projector',
          name: 'Freeze or unfreeze the Room view',
          keys: 'Ctrl+Shift+P',
          run: () => room.toggleFreeze(),
        },
        {
          group: 'Workshop and projector',
          name: 'Switch row spacing: compact or comfortable',
          keys: 'Ctrl+Shift+D',
          keywords: 'density',
          run: switchDensity,
        },
        ...TABS.map((tab): Command => ({
          group: 'Study setup',
          name: `Study setup: ${tab.name}`,
          run: () => openSetup(tab.id),
        })),
        {
          group: 'File',
          name: 'Export study file',
          keys: 'Ctrl+Shift+S',
          keywords: 'save a copy clean send backup without undo history',
          note: { text: 'Leaves out undo history', tone: 'plain' },
          run: saveCopy,
        },
        { group: 'File', name: 'Open a study', run: openStudy },
        { group: 'File', name: 'New study', run: newStudy },
        { group: 'File', name: 'Import an existing PHA', run: importPha },
        { group: 'File', name: 'Go to start screen', run: closeStudy },
      ]
    : [];

  // ---- keyboard shortcuts ----
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The rating box and dialogs have their own keys.
      if (!study || document.querySelector('.picker, dialog[open]')) return;
      const key = event.key.toLowerCase();
      const active = document.activeElement as HTMLElement | null;
      const run_ = (name: string) => {
        event.preventDefault();
        commands.find((c) => c.name === name)?.run();
      };
      if (event.ctrlKey && key === 'k') {
        event.preventDefault();
        setCommandsOpen((open) => !open);
      } else if (commandsOpen) {
        return;
      } else if (event.ctrlKey && event.shiftKey && key === 'd') {
        event.preventDefault();
        switchDensity(); // before Ctrl+D, and on every screen
      } else if (event.ctrlKey && event.shiftKey && key === 's') {
        run_('Export study file');
      } else if (event.ctrlKey && key === 'l') {
        run_('Go to LOPA');
      } else if (event.ctrlKey && event.shiftKey && key === 'p') {
        event.preventDefault(); // otherwise Windows offers to print
        room.toggleFreeze();
      } else if (view !== 'hazop' && !(event.ctrlKey && (key === 'z' || key === 'y'))) {
        return; // away from the worksheet, only Undo and Redo keep their keys
      } else if (event.ctrlKey && key === 'enter') {
        event.preventDefault();
        const typedNewCause = active?.dataset.dirty && active.dataset.cell?.startsWith('add:cause:');
        const { scenario } = flush(); // leaving the cell already adds a typed cause
        if (deviation && !typedNewCause) newCause(deviation.id, scenario, '');
      } else if (event.ctrlKey && (key === 'z' || key === 'y')) {
        // While a cell has unsaved typing, Ctrl+Z undoes the typing, as in any text box.
        if (active?.dataset.dirty) return;
        run_(key === 'y' || event.shiftKey ? 'Redo' : 'Undo');
      } else if (event.ctrlKey && key === 'd') run_('Copy cause');
      else if (event.ctrlKey && event.shiftKey && key === 'delete') run_('Delete cause');
      else if (event.altKey && key === 'arrowup') run_('Move cause up');
      else if (event.altKey && key === 'arrowdown') run_('Move cause down');
      else if (event.altKey && (key === 'pagedown' || key === 'pageup')) {
        event.preventDefault();
        const next = deviations[deviations.indexOf(deviation!) + (key === 'pagedown' ? 1 : -1)];
        if (next) goDeviation(next.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const newStudyDialog = choosing && <NewStudy onCreate={createStudy} onClose={() => setChoosing(false)} />;

  // ---- files dragged onto the window ----
  const dragging = useFileDrop((paths) => {
    if (document.querySelector('dialog[open]')) return; // answer the question first
    const { file, setups } = sortDropped(paths);
    if (file) openFile(file);
    else if (!study && setups.length) setups.forEach(addTemplate);
    else if (setups.length) setError('To load a setup into this study, use Study setup.');
    else setError('That is not a Hazwright study. Drop a .hazw file.');
  });

  if (importing) return <Import onDone={imported} onCancel={() => setImporting(false)} />;

  if (!study)
    return (
      <>
        <Welcome
          onNew={newStudy}
          onUseTemplate={(file) => createStudy({ file })}
          onOpen={openStudy}
          onImport={importPha}
          onOpenFile={openFile}
          error={error}
          onCloseError={() => setError('')}
        />
        {newStudyDialog}
        {dragging && <DropHint />}
      </>
    );

  // The status bar's two tallies.
  const started = deviations.filter((d) => index.childrenOf(d.id).length > 0).length;
  const causeTotal = deviations.reduce((sum, d) => sum + index.childrenOf(d.id).length, 0);
  const progress =
    view === 'hazop' && node
      ? `${node.text || 'Unnamed node'}: ${started} of ${deviations.length} deviations started, ${causeTotal} ${causeTotal === 1 ? 'cause' : 'causes'}`
      : '';
  const met = sheets.filter((s) => s.verdict.state === 'met').length;
  const lopaTally = sheets.length ? `LOPA: ${met} of ${sheets.length} meet target` : '';

  return (
    <div className="app">
      <header className="bar">
        <strong>Hazwright</strong>
        <span title={study.path}>{study.title}</span>
        <Menu
          label="File"
          items={[
            { name: 'New study', run: newStudy },
            { name: 'Open a study', run: openStudy },
            { name: 'Import an existing PHA', run: importPha },
            { name: 'Export study file', run: saveCopy },
            { name: 'Export PDF report', run: () => goView('report') },
            { name: 'Start screen', run: closeStudy },
          ]}
        />
        <span className="group spacer">
          <Button kind="subtle" disabled={!study.undo} title={study.undo ?? ''} onClick={() => history('undo')}>
            Undo
          </Button>
          <Button kind="subtle" disabled={!study.redo} title={study.redo ?? ''} onClick={() => history('redo')}>
            Redo
          </Button>
        </span>
        <span className="group views">
          <Button kind="subtle" aria-current={view === 'hazop' || undefined} onClick={() => goView('hazop')}>
            HAZOP
          </Button>
          <Button kind="subtle" aria-current={view === 'lopa' || undefined} onClick={() => goView('lopa')}>
            LOPA
          </Button>
          <Button kind="subtle" aria-current={view === 'report' || undefined} onClick={() => goView('report')}>
            Report
          </Button>
          <Button
            kind="subtle"
            aria-current={view === 'setup' || undefined}
            onClick={() => openSetup(view === 'lopa' ? 'lopa' : undefined)}
          >
            Study setup
          </Button>
        </span>
        <span className="group">
          <Button kind="subtle" onClick={() => newNode()}>
            New node
          </Button>
        </span>
        <details className="keys">
          <summary>Keys</summary>
          <dl>
            {KEY_HELP.map(([keys, does]) => (
              <div key={keys}>
                <dt>{keys}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </details>
        <Button onClick={() => setCommandsOpen(true)}>Commands (Ctrl+K)</Button>
        <Button kind="primary" onClick={openRoom}>
          Room view
        </Button>
      </header>
      {error && <Message kind="error" text={error} onClose={() => setError('')} />}
      {note && <Message kind="info" text={note} onClose={() => setNote('')} />}
      {unsaved.map((entry, i) => (
        <div className="unsaved" role="alert" key={i}>
          <p>
            <strong>Not saved:</strong> “{entry.words}”<small>{entry.reason}</small>
          </p>
          <Button kind="primary" onClick={() => send(entry.action)}>
            Try again
          </Button>
          <Button kind="subtle" onClick={() => setUnsaved((list) => list.filter((u) => u !== entry))}>
            Discard
          </Button>
        </div>
      ))}
      {view === 'setup' ? (
        <Setup
          first={setupTab}
          entries={study.entries}
          send={send}
          files={files}
          undo={study.undo}
          onUndo={() => history('undo')}
        />
      ) : view === 'report' ? (
        <ReportScreen entries={study.entries} title={study.title} send={send} onExportStudy={saveCopy} />
      ) : view === 'lopa' ? (
        <Lopa
          entries={study.entries}
          index={index}
          sheetId={sheetId}
          restored={restored}
          send={send}
          onSheet={(id) => {
            setRestored(null);
            setSheetId(id);
          }}
          onDraft={(sheet, cell, text) => {
            if (text === null) {
              draftCopy.cancel();
              return run(() => api.saveDraft(null));
            }
            draftCopy.push({ deviation: sheet, cell, text });
          }}
          focus={(cell) => (focusNext.current = cell)}
          onCause={(node, deviation) => goDeviation(deviation, node)}
          onSetup={() => openSetup('lopa')}
        />
      ) : node ? (
        <div className="body">
          <StudyTree
            key={study.path}
            index={index}
            setup={setup}
            node={node}
            deviationId={deviation?.id ?? ''}
            onNode={goNode}
            onDeviation={goDeviation}
            onAddNode={newNode}
            onAddDeviation={newDeviation}
          />
          {deviation ? (
            <Sheet
              entries={study.entries}
              index={index}
              node={node}
              deviation={deviation}
              setup={setup}
              matrix={matrixOf(study.entries)}
              restored={restored}
              edits={edits}
            />
          ) : (
            <main className="welcome">
              <p>This node has no deviations.</p>
              <Button kind="primary" onClick={() => commands.find((c) => c.name === 'New deviation')?.run()}>
                Add a deviation
              </Button>
            </main>
          )}
        </div>
      ) : (
        <div className="welcome">
          <p>This study has no nodes yet.</p>
          <Button kind="primary" onClick={() => newNode()}>
            Add a node
          </Button>
        </div>
      )}
      {commandsOpen && <Commands commands={commands} onClose={() => setCommandsOpen(false)} />}
      <StatusBar
        save={unsaved.length ? 'unsaved' : error ? 'error' : 'saved'}
        progress={progress}
        lopa={lopaTally}
        density={density}
        onDensity={switchDensity}
        roomOpen={roomOpen}
        frozen={roomFrozen}
        onFreeze={() => room.toggleFreeze()}
      />
      {newStudyDialog}
      {dragging && <DropHint />}
    </div>
  );
}

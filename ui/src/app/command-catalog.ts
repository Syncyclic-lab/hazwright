// The commands that are there on every screen: their names, keys, and the everyday words that find them.
// App.tsx gives each one its work. Kept apart from it so that a test can search them.
import type { Command } from './command-list';
import { BAR_PLACES, TOOL_PLACES, type Place, type View } from './places';

/** `usualOn` is the screens where it is offered before anything is typed. */
type Entry = Omit<Command, 'run' | 'usual'> & { usualOn?: readonly View[] | 'all' };

const entry = (e: Entry) => e;

/** In the order they are offered. */
export const CATALOG = {
  newLopa: entry({ group: 'Edit', name: 'New LOPA sheet', keywords: 'add layer of protection', usualOn: ['lopa'] }),
  newNode: entry({ group: 'Edit', name: 'New node', keywords: 'add', usualOn: ['hazop', 'pid', 'prep'] }),
  find: entry({ group: 'Edit', name: 'Find in study', keys: 'Ctrl+F', keywords: 'search locate', usualOn: 'all' }),
  replace: entry({ group: 'Edit', name: 'Find and replace', keys: 'Ctrl+H', keywords: 'search substitute reword' }),
  undo: entry({ group: 'Edit', name: 'Undo', keys: 'Ctrl+Z', keywords: 'go back mistake', usualOn: 'all' }),
  redo: entry({ group: 'Edit', name: 'Redo', keys: 'Ctrl+Y' }),
  startSession: entry({
    group: 'Workshop and projector', name: 'Start session', keywords: 'begin workshop meeting attendance attendees team present day', usualOn: 'all',
  }),
  endSession: entry({
    group: 'Workshop and projector', name: 'End session', keywords: 'finish stop close workshop meeting attendance day', usualOn: 'all',
  }),
  parkingLot: entry({
    group: 'Workshop and projector', name: 'Quick parking lot', keys: 'Ctrl+Shift+N', keywords: 'note question follow up issue', usualOn: ['hazop', 'lopa', 'pid', 'checklists'],
  }),
  parkingDrawer: entry({
    group: 'Workshop and projector', name: 'Show or hide the Parking lot', keys: 'Ctrl+Shift+Q', keywords: 'psi gap assumption redline open list',
  }),
  dailySummary: entry({
    group: 'Workshop and projector', name: 'Daily summary', keywords: '4:30 pm wrap up brief plant manager email attendance',
  }),
  room: entry({ group: 'Workshop and projector', name: 'Open Room view', keywords: 'projector second screen window', usualOn: 'all' }),
  freeze: entry({ group: 'Workshop and projector', name: 'Freeze or unfreeze the Room view', keys: 'Ctrl+Shift+P', keywords: 'projector hold' }),
  ai: entry({
    group: 'Workshop and projector', name: 'Open AI Assistant', keys: 'Ctrl+Shift+A', keywords: 'ai ollama claude openai gemini local llm suggest brainstorm',
  }),
  density: entry({
    group: 'Workshop and projector', name: 'Switch row spacing: compact or comfortable', keys: 'Ctrl+Shift+D', keywords: 'density',
  }),
  exportStudy: entry({
    group: 'File', name: 'Export study file', keys: 'Ctrl+Shift+S', keywords: 'save as a copy clean send backup back up without undo history',
    note: { text: 'Leaves out undo history', tone: 'plain' }, usualOn: ['projects', 'report', 'setup'],
  }),
  exportEncrypted: entry({
    group: 'File', name: 'Save a password protected copy…', keywords: 'export encrypt encrypted copy passphrase lock itar security backup',
    note: { text: 'Asks for a password', tone: 'plain' },
  }),
  openStudy: entry({ group: 'File', name: 'Open a study', keywords: 'file load' }),
  newStudy: entry({ group: 'File', name: 'New study', keywords: 'file create start' }),
  importPha: entry({ group: 'File', name: 'Import an existing PHA', keywords: 'excel word csv pha-pro open-pha load' }),
  startScreen: entry({ group: 'File', name: 'Go to start screen', keywords: 'close study home recent' }),
};

export type CommandId = keyof typeof CATALOG;

/** A command from the list above, with its work. */
export function command(id: CommandId, run: () => void, view: View): Command {
  const { usualOn, ...words } = CATALOG[id];
  return { ...words, run, usual: usualOn === 'all' || usualOn?.includes(view) };
}

/** On the HAZOP sheet only, where there is a cursor to say which one. */
export const DELETE_ITEM: Omit<Command, 'run'> = {
  group: 'Edit', name: 'Remove this safeguard or recommendation', keys: 'Delete', keywords: 'delete action from this row',
};

export const PLACES: Place[] = [...BAR_PLACES, ...TOOL_PLACES];

export const placeCommand = (place: Place, run: () => void): Command => ({
  group: 'Go to', name: `Go to ${place.name}`, keys: place.keys, keywords: place.words, run,
});

/** Everyday words for each tab of Study setup, by the tab's id. */
const SETUP_WORDS: Record<string, string> = {
  matrix: 'severity frequency likelihood ranking categories colour color',
  hazop: 'columns node type types deviations guidewords pick list word list template worksheet',
  lopa: 'columns tmel target frequency initiating event usual values pfd layers',
  appearance: 'font size colour color theme spacing grid lines badge appearance',
  file: 'template reuse save load setup file share',
};

export const setupCommand = (tab: { id: string; name: string }, run: () => void): Command => ({
  group: 'Study setup', name: `Study setup: ${tab.name}`, keywords: SETUP_WORDS[tab.id], run,
});

// What the Ctrl+K box lists and in what order. Pure logic, so it is easy to test.

export type Command = {
  name: string;
  /** The keys that do the same thing, such as "Ctrl+D". */
  keys?: string;
  run: () => void;
  /** Which heading it sits under. */
  group?: GroupName;
  /** A few words about where things stand, such as "Gap 10×". */
  note?: { text: string; tone: 'good' | 'bad' | 'plain' };
  /** Other words people might type for it. */
  keywords?: string;
  /** One of the things most often wanted on the screen that is open. Offered before anything is typed. */
  usual?: boolean;
  /** One line of this study, such as a node. Left out until something is typed, and never kept as recently used. */
  searchOnly?: boolean;
};

export type GroupName = 'Suggested' | 'Go to' | 'Edit' | 'Workshop and projector' | 'Study setup' | 'File' | 'Other';

/** How many suggestions come before the places. */
const SUGGESTIONS = 7;
/** How many of them may be commands used recently, so that the usual ones keep their place. */
const RECENT = 3;

/** As typed on screen, and again without the marks people leave out: "P&ID" is also "pid", "what-if" also "whatif". */
const searchable = (text: string) => {
  const low = text.toLowerCase();
  return ` ${low} ${low.replace(/[-&]/g, '')}`;
};

/** 2 when a word of the text starts like this, 1 when it is inside one, 0 when it is not there. */
function hit(text: string, word: string): number {
  const at = (w: string) => (new RegExp(`[^a-z0-9]${w.replace(/[^a-z0-9]/g, '\\$&')}`).test(text) ? 2 : text.includes(w) ? 1 : 0);
  return at(word) || (word.length > 3 && word.endsWith('s') ? at(word.slice(0, -1)) : 0);
}

/** How well a command fits the words, or 0 when one of them is nowhere in it. Its name counts for more than its keywords. */
function score(command: Command, words: string[]): number {
  const name = searchable(command.name);
  const more = searchable(command.keywords ?? '');
  let total = 0;
  for (const word of words) {
    const best = Math.max([0, 2, 4][hit(name, word)]!, [0, 1, 3][hit(more, word)]!);
    if (!best) return 0;
    total += best;
  }
  // Between equals, the program's own commands come before the lines of a long study.
  return command.searchOnly ? total - 0.5 : total;
}

/** The commands that have every typed word in their name or keywords, in any order, best first. */
export function find(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/[\s-]+/).filter(Boolean);
  return commands
    .map((command) => ({ command, fit: score(command, words) }))
    .filter(({ fit }) => fit > 0)
    .sort((a, b) => b.fit - a.fit)
    .map(({ command }) => command);
}

/** Before anything is typed: what was used last and what this screen is mostly used for, then the places to go. */
export function starting(commands: Command[], recent: string[]): Command[] {
  const offered = commands.filter((c) => !c.searchOnly && c.group !== 'Go to');
  const used = recent.flatMap((name) => offered.find((c) => c.name === name) ?? []).slice(0, RECENT);
  const suggested = [...new Set([...used, ...offered.filter((c) => c.usual)])].slice(0, SUGGESTIONS);
  return [
    ...suggested.map((c): Command => ({ ...c, group: 'Suggested' })),
    ...commands.filter((c) => c.group === 'Go to' && !c.searchOnly),
  ];
}

/** The names used most recently, newest first, with this one added. Places and lines of a study are not kept. */
export const withRecent = (recent: string[], { name, group, searchOnly }: Command): string[] =>
  searchOnly || group === 'Go to' ? recent : [name, ...recent.filter((n) => n !== name)].slice(0, 10);

/** The commands under their headings. The heading of the first command comes first. */
export function grouped(commands: Command[]): { name: GroupName; commands: Command[] }[] {
  const groups = new Map<GroupName, Command[]>();
  for (const command of commands) {
    const name = command.group ?? 'Other';
    groups.set(name, [...(groups.get(name) ?? []), command]);
  }
  return [...groups].map(([name, list]) => ({ name, commands: list }));
}

/** "Ctrl+Shift+D" as the separate keys to draw. */
export const keycaps = (keys: string | undefined): string[] => keys?.split('+') ?? [];

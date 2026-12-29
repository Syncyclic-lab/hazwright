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
  /** Left out until something is typed, so a long list does not bury the rest. */
  searchOnly?: boolean;
};

/** The headings, in the order they are shown. */
const GROUPS = ['Go to', 'Edit', 'Workshop and projector', 'Study setup', 'File', 'Other'] as const;
export type GroupName = (typeof GROUPS)[number];

/** The commands that have every typed word in their name or keywords. */
export function find(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return commands.filter((command) => {
    if (!words.length) return !command.searchOnly;
    const text = `${command.name} ${command.keywords ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The commands under their headings. Headings with nothing under them are left out. */
export function grouped(commands: Command[]): { name: GroupName; commands: Command[] }[] {
  return GROUPS.map((name) => ({ name, commands: commands.filter((c) => (c.group ?? 'Other') === name) })).filter(
    (group) => group.commands.length,
  );
}

/** "Ctrl+Shift+D" as the separate keys to draw. */
export const keycaps = (keys: string | undefined): string[] => keys?.split('+') ?? [];

# 25. Setup cards and a sorted command box

**Goal.** Break the long walls of Study setup into named cards, move columns by
dragging them, and give the Ctrl+K box headings and drawn keys.

**Files.** New: `ui/src/SettingsCard.tsx`, `DragHandle.tsx`, `reorder.ts`,
`command-list.ts`, `setup-summary.ts`, `setup.scss`, `commands.scss`, and a test
beside each file of plain logic. Changed: `Setup.tsx`, the four setup tabs,
`ColumnEditor.tsx`, `Commands.tsx` and `App.tsx`. The Rust code did not change.

## Step 1: the arithmetic, tests first

Three small questions have answers that need no screen, so each has a test.

- `command-list.ts`: which commands match what was typed, under which heading,
  and which keys to draw. `searchOnly` keeps every deviation out of the list until
  you type, so they do not bury the rest.
- `reorder.ts`: while a row is dragged, where would it land? After every other row
  whose middle the pointer has passed.
- `setup-summary.ts`: what a closed card says, such as "7 shown, 1 of your own".

Run `npm test`.

## Step 2: cards (`SettingsCard.tsx`)

A `SettingsCard` has a name, one line on what it is for, and a control at the side.
A `SettingsExpander` opens to show more. It is the browser's `<details>`, so the
keyboard works without code of ours. `SettingsGroup` puts a heading over cards that
belong together. Each tab is now a list of these, and the card you most likely came
for starts open.

`Setup.tsx` gives every tab the same top: its name, and an Undo button that says
what it would take back. It is the same Undo as the one in the header.

## Step 3: moving rows (`DragHandle.tsx`)

The grip can be dragged, moved with the Up and Down keys, or clicked for **Move up**
and **Move down**, because not everyone can drag.

It listens for pointer events. The browser's own drag and drop would not work: the
Windows program takes drops for itself so that a study file can be dragged in, and
we keep that (`dragDropEnabled` stays at its default in `tauri.conf.json`).

`setPointerCapture` keeps the pointer's messages coming to the grip while the
pointer is over other rows. While dragging, nothing moves: the grip only marks a row
with `data-drop`, and the style sheet draws a blue line there. On release the new
order is saved as one change.

Columns and node types can be moved. The first node type is the one **New node** uses.

## Step 4: the command box (`Commands.tsx`)

`App.tsx` gives each command a `group`, and sometimes a `note` (a LOPA sheet shows
its gap) or `keywords` (typing "density" finds row spacing). The arrow keys follow
the order on screen. Two new keys: **Ctrl+L** goes to the LOPA sheets and
**Ctrl+Shift+S** saves a copy.

**Run it.** `npm start`

**You should see** cards under **Study setup**, a grip beside each column, and
headings when you press **Ctrl+K**.

# 26. Rows that give the words more room

**Goal.** Take away the wide actions column, say plainly when words are shared, and
put each cause's LOPA answer on its row.

**Files.** New: `ui/src/row.ts` (with `row.test.ts`), `RowHead.tsx` and
`hazop-rows.scss`. `Sheet.tsx`, `Cell.tsx`, `Menu.tsx` and `App.tsx` changed.

Read them in the steps below. Each step needs only the ones before it.

## Step 1: what the pill says (`row.ts`)

A LOPA sheet remembers the cause it was started from, in `lopa.from`. `lopaPills`
takes every sheet with its answer (`summarize`, from lesson 15) and returns one
pill for each cause that has a sheet: `LOPA: Met`, `LOPA: Gap 10×` or
`LOPA: Not finished`. A cause with several sheets shows the **worst** one, so a
finished sheet can never hide a gap. A cause with none shows `+ LOPA`.

The words carry the meaning and the tint only agrees with them.

## Step 2: the start of a row (`RowHead.tsx`)

The old column was 104 pixels wide to hold two buttons. Now the column holds the
number and a **⋯** menu, and everything else lies in a strip along the foot of the
row: the pill, then **+ Below, Copy, ↑, ↓, Delete**.

Two details matter:

- Each button calls `preventDefault` on mouse down. The cursor stays in its box, so
  moving a cause leaves you where you were.
- The bar buttons have `tabIndex={-1}`. Tab still goes from box to box, and the
  keyboard has the ⋯ menu and the shortcut keys.

## Step 3: showing the bar (`hazop-rows.scss`)

No script decides which row is active. `tr:focus-within` is true while the cursor
is anywhere in the row, and `tr:hover` while the pointer is over it.

The strip is `position: absolute` inside the first cell, so it may be wider than
that cell. The first two columns get `padding-bottom: 30px` to leave room for it.
The room is always there, so nothing jumps when the bar appears.

## Step 4: keeping the columns wide enough (`Sheet.tsx`)

With many columns of your own, the first two could become narrower than the strip,
which would then cover a rating. `tableWidth` works backwards from the share the
first two columns get to the smallest table that gives them room. A table wider
than its pane scrolls sideways, as before.

## Step 5: right click (`Menu.tsx`)

The list of actions moved into `List`, used by both `Menu` and the new
`ContextMenu`. A right click on a row opens it at the pointer. Inside a box the
right click is left alone, because there people want cut, copy, paste and spelling.

## Step 6: shared words (`Cell.tsx`)

Before, you typed, left the box, and then a dialog asked where the change belonged.
Now a box whose words other causes use has an amber edge, and two buttons above it
while the cursor is there:

- **Only this row** (where every edit starts, so other causes are never changed
  by accident)
- **Edit everywhere (3)**

`Ctrl+E` switches between them. The choice travels with the save:
`onCommit(text, everywhere)`, then the same `editItem` action as before. Rust did
not change.

The buttons float over the row above instead of pushing the sheet down, so a click
lands where you aimed it.

The dialog, `rewording` and `revision` are gone from `App.tsx`.

## Step 7: LOPA opens, it does not repeat

`lopaFrom` in `App.tsx` now opens the cause's sheet if there is one, and only makes
a new one if there is none. The **LOPA** link in the matrix does the same.

## One thing the tests taught

With no window manager, as in the test run, a window that lost the keyboard to the
Room view does not get it back, so `:focus-within` matches nothing. The row checks
in `tests/app.mjs` therefore run before the Room view opens.

**Run it.** `npm start`

**You should see** a narrow number column, a `+ LOPA` pill under each cause, and the
action bar on the row you are working in. Give two causes the same safeguard, then
click into it.

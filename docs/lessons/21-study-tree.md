# 21. One tree to move around, and a header that stays

**Goal.** Get to any deviation from one list, and keep the node in view however far
down the causes go.

**Files.** New: `ui/src/tree.ts` (with `tree.test.ts`), `StudyTree.tsx`, `NodeBanner.tsx`
and `hazop-nav.scss`. `Sheet.tsx` and `App.tsx` changed.

Read them in the steps below. Each step needs only the ones before it.

## Step 1: what the tree shows (`tree.ts`)

Before, there were two lists: the nodes, and under them the deviations of one node.
Now there is one, with each node's deviations under it.

`studyTree` takes the index and the words typed in the filter box, and returns one
`Branch` for each node to show:

- `number` is the node's place in the whole study, so filtering never renumbers it.
- `deviations` are those that match. A line matches when every typed word is in the
  node's name and the deviation's name put together. So `reactor` keeps a whole node,
  and `reactor pressure` keeps one line of it.
- `started` and `total` give the `3/6` beside a node. A deviation has started when it
  has a cause. They count all of the node's deviations, filtered or not.

There is no React in this file, so `tree.test.ts` can check it in milliseconds.

## Step 2: the tree on screen (`StudyTree.tsx`)

The tree is three parts in a column: the filter, the list, and the two add buttons.
Only the list scrolls, so the other two are always there.

- **Open and closed.** `open` is a set of node ids. Going to a node or deviation, by
  any route, adds its node. `stillOpen`, outside the component, remembers the set
  while you visit LOPA or Study setup.
- **Keys.** One `onKeyDown` on the list handles the arrows. Up and Down move the
  focus, Right opens a node, Left closes it. It ignores Alt and Ctrl, which belong
  to the sheet (Alt+Up moves a cause).
- **Filter.** Enter goes to the first line found, ready for a cause. Escape clears.
  The box sets `data-dirty` while it has words, so Ctrl+Z undoes the typing there
  and leaves the study alone.
- **Progress.** A `<progress>` element draws the thin line under each node. A filled
  dot or a ring marks each deviation, so colour is not the only sign.

## Step 3: the pinned header (`NodeBanner.tsx`)

The banner only arranges things. `Sheet.tsx` still makes each box with the same
`cell` and `own` functions as before, so saving, undo and crash recovery work as
they did, and passes the boxes in.

Folding **removes** the design intent and the team's node boxes instead of hiding
them. Enter moves to the next box in the page; a hidden box cannot take the cursor,
so Enter would seem to do nothing. The one exception is `mustOpen`: if words
recovered after a crash belong to a folded box, it is shown.

Folded or open is kept in `localStorage`, like the row spacing: it is this
computer's choice, so it is not in the study file.

## Step 4: making it stay put (`hazop-nav.scss`)

The header does not use `position: sticky`. The work area is a column: the header,
then `.sheet-scroll`, which takes the rest of the height and is the only part that
scrolls. The header cannot move because it is not inside anything that moves, and
the column titles can still stick to the top of the scrolling part.

## Step 5: one place for the tree (`App.tsx`)

`App` now puts the tree and the sheet side by side. A node with no deviations used
to hide both lists. Now the tree stays, with a button to add a deviation.

**Run it.** `npm start`

**You should see** the tree on the left with a count beside each node. Type part of a
deviation's name in the filter and press Enter. Press the arrow beside **Node 1 of
1** and the header folds to one line. Add causes until the sheet scrolls: the header
stays.

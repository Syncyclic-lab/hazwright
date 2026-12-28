# 14. Let each team build its own HAZOP

**Goal.** Every company lays out a HAZOP worksheet differently. After this lesson a
team can name, order, size and hide the columns, add its own, add boxes to a node,
list the deviations each kind of equipment starts with, and carry all of it from one
study to the next in a file.

**Files.** New: `columns.rs`, `hazop.rs`, `template.rs` and `tests/hazop.rs` in the
core; `columns.ts`, `hazop.ts`, `ColumnEditor.tsx`, `HazopTab.tsx`,
`SetupFileTab.tsx`, `Menu.tsx` and `AddDeviation.tsx` on screen. `Sheet.tsx` is
rewritten.

## Step 1. A column is only a description

`columns.rs` defines a `Column`: a permanent id, a name, a type (words or pick
list), a width, and whether it is hidden or built in. The column holds no words.
What someone types goes on the cause or node, in `Record::values`, under
`col.<column id>` (lesson 12 explains values).

So renaming a column changes one line of the setup and touches no cause. A pick
list works the same way one level down: a cause stores the *id* of a choice, so
rewording "Open" to "Still open" rewords every row that picked it.

Nothing in `columns.rs` knows about HAZOP, so LOPA uses it too.

## Step 2. The HAZOP setup

`hazop.rs` holds the columns, the node boxes, the node types with their deviations,
and the guidewords and parameters. It follows the three steps at the top of
`setup.rs`: a struct with a `Default`, one line in `seed`, and its own action,
`Action::Hazop`. That is all it takes for a change to be saved at once, undone,
and carried inside the study file.

The screen sends one part at a time (`HazopEdit::Columns`, `NodeTypes` and so on).
`check_setup` tidies it and refuses what would not work, such as two columns with
one name or a hidden Cause column. A refused change leaves the file as it was.

## Step 3. Removing a column must remove its words

If a column went but its words stayed in the file, **Save a copy** would send a
customer words that nobody can see. So `drop_values` removes them in the *same
step* as the column. One Undo brings both back. `keeps_value` decides what goes:
the column was removed, or changed type, or the chosen choice was removed.

## Step 4. Draw the sheet from the setup

`hazop.ts` answers the two questions the sheet asks. `layout` lists the columns in
order, adding one for each rating point of the risk matrix (lesson 12) and
remembering where the team dragged it. `boxAfterCause` says where the cursor goes
once a cause is typed, which used to be "the consequence" and now depends on the
team's order.

`Sheet.tsx` then loops over those columns: one `switch` for the built-in boxes,
and one function, `own`, for the team's.

Every action also has a button with words on it: **Add cause**, an **Actions** menu
on each row, **Add node**, **Add deviation**. Keys still work, but nobody has to
know one. `Menu.tsx` keeps the cursor where it is until it is clicked, so a
half-typed box is saved before the action happens.

## Step 5. Take your setup with you

`template.rs` writes every setup record, and no study words, to a `.hazsetup` file.
Loading it sends the file's text back as `Action::UseSetup`. Each part goes through
the same edit and the same checks as a change made on screen, and Undo takes the
whole load back. `main.rs` only reads and writes the file.

## Check it

```
cargo test -p hazwright-core --test hazop    # columns, undo, and the setup file
npm test                                     # hazop.ts and columns.ts
npm run test:app                             # the real program (lesson 7)
```

**You should see** every test pass. Then in the program: open **Study setup**, the
**HAZOP** tab, add a pick-list column called Status with choices Open and Done, and
close the screen. The sheet has the new column. Press Undo and it is gone.

# 13. Your own risk matrix

**Goal.** A team can make the matrix match their company's, then rate causes with it.

**Files.** `ui/src/RiskCell.tsx`, `MatrixEditor.tsx`, `Setup.tsx`, `Field.tsx` are new.
`App.tsx`, `Sheet.tsx`, `Room.tsx` changed. In Rust, `matrix.rs` learns to save the
matrix to a file and load it.

## Rating a cause (`RiskCell.tsx`)

One component does it: a button that shows the rating, and a box with the grid. Any
screen can use it, so the worksheet and LOPA rate risk the same way. Clicking is
enough; typing the two codes is the quicker way.

## Editing the matrix (`MatrixEditor.tsx`)

The grid you edit is the grid you rate with. Level names sit round its edge as text
boxes and each square is a drop-down, so nothing has to be discovered by hovering.
Each change is one `MatrixEdit` (lesson 12), which is why Undo works here.

Removing something that causes are rated with asks first. Nothing is erased: the
rating is kept and shows again if the level comes back through Undo.

`Field.tsx` is the small text box. It saves on Enter or on moving away, not on each
letter, so one change is one step of Undo.

## One place for settings (`Setup.tsx`)

**Study setup** in the header lists one tab per part of the program. A new part adds
one line to `TABS`.

## A file to reuse (`matrix.rs`)

`export_matrix` writes `{"hazwrightRiskMatrix": 1, "matrix": …}`. The first name is
checked on loading, so another JSON file is refused. A loaded matrix goes through the
same `check` as a typed change.

**Run it.** `npm start`, then `npm run test:app` on the built program.

**You should see** a **Rate** button in two new columns, and **Study setup** showing a
5 × 5 grid that you can change.

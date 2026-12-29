# 20. Pick severity and frequency, read the risk

**Goal.** On each cause, choose how bad and how often, before and after safeguards,
and let the team's matrix give the rank.

**Files.** `ui/src/RiskCell.tsx` is rewritten, `ui/src/risk.scss` is new.
`risk.ts`, `Sheet.tsx` and `matrix.rs` changed.

## Two boxes and an answer (`RiskCell.tsx`)

Each rating column holds a severity box, a frequency box and the rank. The rank is
never typed: `ratingOf` looks it up in the grid, so it cannot disagree with the
matrix. Change the matrix and every cause follows.

The boxes are ordinary drop-downs, so typing a code such as `4` or `D` picks it. A
team with several consequence categories gets one severity box for each, and the
rank is the highest of them.

## The matrix as a second way in

Clicking the rank opens the grid beside it. Pointing at a square lights its two
headings and describes it: what that severity and frequency mean, what the company
requires, and the LOPA target. **Open LOPA for this cause** starts the sheet.

The flyout is drawn with `createPortal`, outside the table, so the table's row
styles and scrolling cannot clip it. `beside` keeps it on screen.

## Defaults (`matrix.rs`)

A new study rates **Before safeguards** and **After safeguards**, with one severity
each. The rank colours are pale blue, yellow, orange and pink, which stay apart for
people who cannot tell red from green, and every rank also shows its code and name.
Studies you already have keep their own matrix.

"Frequency" is what the screen says. The code still says `likelihood`, because that
name is inside study files.

**Run it.** `npm start`

**You should see** `Sev` and `Freq` boxes on every cause. Choose `4` and `D` and the
button under them reads **4D High**.

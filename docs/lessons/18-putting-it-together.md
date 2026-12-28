# 18. Put the sections together

**Goal.** The risk matrix, HAZOP, LOPA and the Room view work as one program.

**Files.** `ui/src/lookback.ts` (new), `Recorded.tsx`, `Sheet.tsx`, `App.tsx`.

**What was added when the branches met.**

- The Room view's lower table uses the team's own columns, ratings included, and can show every LOPA sheet.
- Each HAZOP cause has a **LOPA** button that starts a sheet from it, so nothing is typed twice.
- A **File** menu in the header holds New study, Open a study and Save a copy.
- A study from an earlier version is brought up to date inside one stamped write (`Study::upgrade`).

**You should see** the same column names on the sheet and on the projector.

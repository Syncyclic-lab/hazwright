# Hazwright PHA Usability Acceptance Contract

This document is the single source of truth for whether Hazwright is ready for a real PHA meeting.
Every item below is written as a concrete **pass / fail** behaviour in the running Windows desktop app.
**Nothing counts as done** until it passes in automated unit tests, Linux E2E, **and** the real Windows WebView2 E2E gate with screenshot verification.

## Systemic QA & Delivery Rules

1. **Small delivery gates**: Ship one gate at a time, merge only after CI (including Windows E2E + screenshots) is green, and verify the built installer/artifacts before starting the next gate.
2. **Real Windows E2E on every push/PR**: `.github/workflows/build.yml` runs `tests/acceptance-app.mjs` and `tests/acceptance-report-app.mjs` against the compiled Windows `hazwright.exe` via WebView2 + `msedgedriver`, capturing screenshots at real laptop sizes (`1093×768` for 1366×768 @ 125% scaling and `1366×768`).
3. **Tests verify user intent, never broken legacy behaviour**: When a user requirement changes a behaviour (e.g. Escape keeping text), update tests to protect the required behaviour.
4. **No silent data loss or hidden forced sections**: Every user input persists faithfully and every report/UI section is user-controllable.

---

## Gate 0 — QA Gate & Immediate Bleeding Fixes (Verified & Merged on `main`)

- [x] **A09 — Top bar uniform across Compact & Comfortable**: Every button/menu in the top command bar (`File`, `Undo`, `Redo`, `Prep`, `HAZOP`, `LOPA`, `P&ID`, `Checklists`, `Recommendations`, `Quality`, `Report`, `Study setup`, `Tools`, `AI`, `Commands`, `Room view`) has identical height in both Compact and Comfortable density and stays cleanly aligned on one row at `1093px` width (1366×768 @ 125% Windows scaling) with zero malformation or orphan wrapping.
- [x] **A10 — The key list has no overflow and closes on click-away / Escape**: `Keyboard shortcuts` in the `Commands` box shows the full `Ctrl+E` description (`Shared words: all rows or one`) with zero text clipping/overflow, and clicking anywhere outside or pressing `Escape` immediately closes it.
- [x] **A16 — Clicking Room view toggles open and closed**: Clicking `Room view` opens the Room view window; clicking it again while open closes the Room view window and updates the button state.
- [x] **A17 — Room view supports true OS fullscreen**: Room view has a `Full screen` / `Exit full screen` button (and `F11` shortcut) that invokes native OS fullscreen (`set_fullscreen(true)`) so it covers the Windows taskbar completely.
- [x] **A21 — No report sections stuck at the end**: Attendance, Parking Lot, MOC/Change Log, Safety-Critical Equipment, Attachments, Checklists, Bowties, and Risk Assessments are all first-class sections in the Report Builder section list — they can be reordered anywhere, renamed, toggled off, and never forced onto the tail of the PDF/DOCX.
- [x] **A24 — Checklists easy to find**: `Checklists` is directly accessible in the top-level navigation bar (not buried inside the `Tools` dropdown).
- [x] **A28a — Quick Parking Lot preserves category & deviation**: Adding a Quick Parking Lot item with category `Question` (or `Action`, `Follow-up`, `Data needed`) and a selected deviation saves that exact category and deviation without overwriting to `Off-Topic` or dropping the deviation.
- [x] **A29 — Compact 1366×768 sheet legibility**: Rating boxes do not clip awkwardly mid-word, and Recommendations remains reachable and legible on a 1366×768 screen.

---

## Gate 1 — Worksheet Core: Real Cell Selection, Keyboard Flow, Drag/Drop & All Deviations (Verified & Merged on `main`)

- [x] **A01 — Fast keyboard flow (Consequence → Severity → Frequency → Safeguards)**: Pressing `Tab` or `Enter` from Consequence goes directly to Severity, then Frequency, then Safeguards, skipping inline action buttons (`+ LOPA`, `BowTie`, `Matrix`, drag/delete buttons).
- [x] **A02 — Escape preserves typed text and selects cell**: Pressing `Escape` while editing a cell commits/keeps the typed text, exits text editing, and leaves the cell highlighted/selected.
- [x] **A03 — Single-click selects cell & updates Room view; double-click edits**: Single-clicking a cell highlights/selects it and immediately points Room view to that row/cell; double-clicking (or pressing `Enter`/`F2`) opens text editing.
- [x] **A04 — Copy consequence to target cause/deviation**: Copying a consequence allows pasting or targeting it into another cause or deviation rather than only duplicating in place.
- [x] **A05 — Drag consequences within a cause or to another cause**: Consequences have drag handles to reorder within the same cause or drag across to a different cause (with full undo/redo).
- [x] **A06 — Copy cell & all proceeding scenario data**: Selecting any cell allows copying that cell and all proceeding columns (downstream in that scenario) and pasting into any scenario in any deviation.
- [x] **A07 — View all deviations at once**: The HAZOP sheet header has one switch, "Show: This deviation | This node | Whole study". The two wider views put every deviation in one scrolling worksheet with clear dividers, and choosing a deviation in the study tree scrolls to it.

---

## Gate 2 — Room View Overhaul: Live Second View, P&ID/Matrix Splits, Text Sizing & Word-Heavy Layout (Verified & Merged on `main`)

- [x] **A11 — Live in-place updates & multi-screen awareness**: Room view live-updates the active field in-place on every keystroke (not just a separate typing strip) and reflects the active module (HAZOP, LOPA, Setup, Checklists) instead of staying stuck on stale HAZOP data.
- [x] **A12 — P&ID view & split screen in Room view**: Room view can display the active node's highlighted P&ID full-screen or side-by-side in split screen with the HAZOP/LOPA content.
- [x] **A13 — Risk Matrix view & split screen in Room view**: Room view can display the Risk Matrix (highlighting the active scenario's rating) full-screen or in split screen identically to P&IDs.
- [x] **A14 — Quick text sizing controls**: Room view provides global and per-section text enlargement/shrinking controls remembered per display.
- [x] **A15 — Multi-consequence causes grouped in Room view**: Room view groups consequences under one shared cause header instead of repeating full cause/safeguards/recommendations rows per consequence.
- [x] **A15b — Word-heavy scenario mode**: Spotlight mode + follow-cursor auto-scroll keeps word-heavy scenarios readable on a conference room projector.

---

## Gate 3 — Report Builder Overhaul: Editable Blocks, Per-Section Orientation & Highlighted P&IDs

- [x] **A19 — Reorderable editable blocks & per-section/page orientation**: Users can add, edit, and reposition text/heading/table/page-break blocks freely between sections, and set Portrait vs. Landscape orientation per section/page in both PDF preview/export and Word export.
- [x] **A20 — Highlighted P&IDs in Report**: Highlighted/marked-up P&ID drawings can be inserted as report blocks (with their highlights baked in), positioned anywhere, oriented Portrait or Landscape, and exported cleanly to PDF and DOCX.

---

## Gate 4 — Connected PHA Logic: Cell-Linked Parking Lot, Matrix-Driven & Custom Quality Checks, Smart Registers & LOPA Auto-Bring

- [x] **A08 — Dropdown (Pick List) columns & LOPA Initiating Event auto-bring**: Pick List columns are front-and-center in HAZOP sheet setup with a built-in `Cause Category` example linked to LOPA Initiating Event tags; when severity meets threshold and cause category matches an IE tag, Hazwright can auto-bring the scenario into LOPA with the matching IE frequency pre-filled.
- [x] **A25 — Recommendation requirements driven by Risk Matrix**: Quality checks read each Risk Matrix rank's structured requirements (`Requires recommendation`, `Requires LOPA`, etc.) rather than guessing from rank names or list position.
- [x] **A26 — User-built & modifiable Quality Checks**: Users can toggle built-in checks, create custom checks via a Simple Rule Builder, and author advanced formula/script checks (with explicit approval before running scripts from external files).
- [x] **A27 — Smart Registers logic**: Safeguard reuse does not falsely warn when shared across consequences of the same cause; High-Risk Scenarios strictly lists high/action-required matrix ranks; Recommendations start with `Open` status and risk-driven priority/due-date guidance.
- [x] **A28b — Cell-linked Parking Lot**: Any cell can be parked with a visible cell indicator, jumped back to from the Parking Lot list, disconnected/unpinned, or converted directly into a Recommendation attached to that scenario.

---

## Gate 5 — Study Setup Customization & Pre-PHA Preparation Workspace

- [x] **A22 — Sheet look-and-feel customization in Study Setup**: Study Setup lets users customize font family, text size, row padding/height, header/zebra colors, and badge styling live on the worksheet.
- [x] **A23 — Pre-PHA Preparation workspace**: The `Prep` screen has its own button in the top bar for scope/boundaries, bulk node setup (name, type, design intent, design conditions, P&IDs), PSI readiness checklist, prior PHA actions/incidents/MOCs, team roster, and a "Ready to meet" checklist.

---

## Gate 6 — Removed

- **A18 — Sharing the Room view over the local network** was built and then taken out on 2026-12-31 at the owner's request. It is not a requirement any more. The Room view window for the projector stays.

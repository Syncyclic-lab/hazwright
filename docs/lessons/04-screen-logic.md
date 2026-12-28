# 4. Screen logic you can test

**Goal.** The thinking the screen needs, with no screen.

**Files.** `package.json`, `ui/tsconfig.json`, `ui/src/model.ts`, `ui/src/model.test.ts`.

## Why TypeScript here
The window is a web page (lesson 5). TypeScript checks that the page handles the same
shapes Rust sends. `model.ts` imports no React and no Tauri, so tests are instant.

## What is in it
- `applyPatch` updates the screen's copy from Rust's small list of changes.
- `buildIndex` builds lookups (children, usage counts) once per change.
- `suggest` ranks earlier wording: starts with your typing, then has a word starting
  with it (so a tag like `LSHH` works), then contains every word. Most used first.

**Run it.** `npm ci` then `npm test`

**You should see** 5 tests pass.

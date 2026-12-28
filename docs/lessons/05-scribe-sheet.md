# 5. The Scribe sheet in a desktop window

**Goal.** A working program.

**Files.** `src-tauri/`, `ui/index.html`, `ui/vite.config.ts`, `ui/src/*.tsx`,
`ui/src/api.ts`, `ui/src/style.scss`.

## How the two halves meet
Tauri opens a Windows window containing the web page, and lets the page call Rust
functions. Each `#[tauri::command]` in `main.rs` has a matching line in `api.ts`.
`capabilities/default.json` lists what a window may ask Windows to do; anything else
is refused. The content security policy in `tauri.conf.json` stops the page loading
anything from the internet, so fonts are bundled.

## Design
The look comes from IBM's Carbon Design System: its buttons and dialogs, its colour
tokens, and its spacing scale (`$spacing-03` is 8 px).

## Rules for a cell (`Cell.tsx`)
- Leaving a cell saves it. Switching to another program does not.
- Enter keeps exactly what you typed. A suggestion is used only if you choose it
  with Down, so wording is never swapped silently.
- While a cell has unsaved typing, Ctrl+Z undoes typing; otherwise it undoes the
  last change to the study.

## `App.tsx`
Actions go into a queue so they reach the file in the order you made them. Each reply
is a patch. `focusNext` remembers where the cursor should go once the new cell is on
screen. Typing is copied to the file after a quarter of a second without a key.

## Sharing wording
If a safeguard is used by several causes, changing it lists them and asks first.

**Run it.** `npm start` (the first build takes a few minutes).

**You should see** a welcome screen. Choose New study, type a cause, press Enter.

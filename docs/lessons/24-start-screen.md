# 24. A start screen that gets you into the meeting

**Goal.** Open last week's study with one click, start a new one from your site's
template, or drag a file onto the window.

**Files.** New: `ui/src/recent.ts`, `recent.test.ts`, `drop.tsx` and `start.scss`.
`Welcome.tsx` is rewritten. `api.ts`, `App.tsx`, `main.rs` and `template.rs` changed.

## 1. Remember what was open (`recent.ts`)

The two lists, recent studies and templates, are this computer's business, so they go
in the browser's storage (`localStorage`), not in any study file. Losing them costs
nothing: every file is still where it was.

The top half of the file is plain functions: move an item to the top, choose the
badge, sort dropped files. They take values and give values back, so
`recent.test.ts` checks them without a window. The bottom half reads and writes the
lists.

`App.tsx` calls `remember` whenever the open study changes, which keeps its node
count and LOPA badge up to date. The badge says **2 LOPA gaps** if any sheet falls
short, **All met** only when every sheet meets its target, and **Draft** otherwise.

**Unfinished typing** comes from the safety copy of lesson 10. `api.ts` notes when
one is written and when a save clears it. After a crash the mark is still there, and
opening the study brings the words back.

**Run it.** `npm test`

## 2. Say when a file has gone (`main.rs`)

`missing_files` is a new command: give it paths, and it returns those that are not
there. The start screen marks them **Not found** before anyone clicks, which is what
you want when a study lives on a memory stick. It is `async` so a slow network drive
cannot freeze the window.

## 3. Start from a template (`template.rs`)

A template is a `.hazsetup` file from lesson 14. `create_with_setup` makes the study,
loads the setup, then empties the undo history, so Ctrl+Z cannot take the template
away by accident. If the file is no good, the new study is removed again.

Saving a setup in **Study setup** adds it to the templates by itself.

**Run it.** `cargo test -p hazwright-core --test hazop`

## 4. Drag a file in (`drop.tsx`, `api.ts`)

A web page is not told where a dragged file lives. Tauri is, and sends the full path
with `onDragDropEvent`. `useFileDrop` listens once and hands the paths to `App.tsx`,
which opens the first `.hazw` among them.

This relies on Tauri's `dragDropEnabled` setting, which is on unless someone turns it
off. While it is on, the ordinary web kind of drag and drop does not work on Windows,
so anything dragged *inside* the window must use pointer events instead.

## 5. The screen (`Welcome.tsx`, `start.scss`)

Two cards: recent studies on the left, ways to start on the right. The last study
has the cursor, so **Enter** carries on where you left off. **Ctrl+N** makes a new
study and **Ctrl+O** opens one. Colours and corners are the `--hw-` variables of
lesson 19.

**Run it.** `npm start`

**You should see** the start screen. Open a study, choose **File**, then **Start
screen**, and it is at the top of the list. Close the program, start it again, and
press **Enter**.

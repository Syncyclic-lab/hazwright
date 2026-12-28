# Hazwright

An offline HAZOP recorder for facilitators, scribes and their customers.
This is **phase 1**: the worksheet and the projector window. It does not yet do
risk ranking, LOPA, quality checks or reports.

## Get the Windows program

Open the **Actions** tab, choose the newest `build` run on `main` or on a pull request,
and download `Hazwright-windows`. It holds an installer and a plain `.exe`.
The installer is not signed yet, so Windows will warn that the publisher is unknown.

## Use it

| Key | What it does |
|---|---|
| Enter | Save the cell and move on |
| Tab, Shift+Tab | Next or previous cell |
| Ctrl+Enter | New cause below this one |
| Down, then Enter | Reuse an earlier safeguard or recommendation |
| Ctrl+D | Copy the cause |
| Ctrl+Shift+Delete | Delete the cause |
| Alt+Up, Alt+Down | Move the cause |
| Alt+PageUp, Alt+PageDown | Previous or next deviation |
| Ctrl+Z, Ctrl+Y | Undo, redo (still works after reopening) |
| Ctrl+K | Find any action, node or deviation by name |

A study is one `.hazw` file (a SQLite database). To send it to someone else, use
**Save a copy** (Ctrl+K, then type "copy"). The copy leaves out the edit history, so
deleted and earlier wording does not travel with it. The study file itself keeps the
history, which is what lets you undo after reopening.

While a study is open there is a `-wal` file beside it. After a crash, open the study
once before copying it, so that the last save is certainly inside the `.hazw` file. If you
put a backup back over a study that crashed, Hazwright notices that the `-wal` file does
not belong to it, renames that file (it is never deleted) and tells you.

If a save fails (a full disk, or a drive that was unplugged), what you typed stays on
screen marked **Not saved**, with a **Try again** button. Fix the cause before closing
the program.

## Build it yourself

Start with [docs/lessons](docs/lessons/README.md). The short version, on Windows
with Rust, Node 22 and the Visual Studio C++ build tools installed:

```
npm ci
npm test
cargo test --workspace
npm run build:exe
```

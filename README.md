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

A study is one `.hazw` file (a SQLite database). Close the program before sending it,
or use **Save a copy**. While a study is open, recent saves sit in a `-wal` file beside it.
If the program or computer crashed, open the study once before copying it.

## Build it yourself

Start with [docs/lessons](docs/lessons/README.md). The short version, on Windows
with Rust, Node 22 and the Visual Studio C++ build tools installed:

```
npm ci
npm test
cargo test --workspace
npm run build:exe
```

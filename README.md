# Hazwright

An offline HAZOP and LOPA tool for facilitators, scribes and their customers.
It has the worksheet, the projector window, risk ratings on the team's own risk
matrix, LOPA sheets and a PDF report builder. It does not yet do quality checks.

## Get the Windows program

Open the **Actions** tab, choose the newest `build` run on `main` or on a pull request,
and download `Hazwright-windows`. It holds an installer and a plain `.exe`.
The installer is not signed yet, so Windows will warn that the publisher is unknown.

## Use it

Hazwright opens on a start screen. Click a recent study to carry on with it, start a **New
study**, or drag a `.hazw` file onto the window. **File**, then **Start screen** brings you
back.

A new study asks what to start from: a standard template or a blank one for HAZOP
(equipment deviations, IEC 61882 guidewords, procedures) and for LOPA (harm to people, loss of
containment, SIL determination), or one of your own setup files.

**Updating an old study.** **Import an existing PHA** reads an Open-PHA study, or an export
from another program in Excel, Word, CSV or HTML. You check how it was read before the new
study is made, and anything left out is listed in a report beside it. Project files from
PHA-Pro and PHAWorks and PDFs are not read: export from those programs first.
[Lesson 29](docs/lessons/29-import.md) says which formats have been tried on real files.

| Key                      | What it does                                 |
| ------------------------ | -------------------------------------------- |
| Enter                    | Save the cell and move on                    |
| Tab, Shift+Tab           | Next or previous cell                        |
| Ctrl+Enter               | New cause below this one                     |
| Down, then Enter         | Reuse an earlier safeguard or recommendation |
| Ctrl+D                   | Copy the cause                               |
| Ctrl+L                   | Go to the LOPA sheets                        |
| Ctrl+E                   | Shared wording: change everywhere or one row |
| Ctrl+Shift+S             | Export the study file, without edit history  |
| Ctrl+Shift+D             | Compact or comfortable rows                  |
| Ctrl+Shift+P             | Freeze or unfreeze the Room view             |
| Ctrl+Shift+Delete        | Delete the cause                             |
| Alt+Up, Alt+Down         | Move the cause                               |
| Alt+PageUp, Alt+PageDown | Previous or next deviation                   |
| Ctrl+Z, Ctrl+Y           | Undo, redo (still works after reopening)     |
| Ctrl+K                   | Find any action, node or deviation by name   |

**Getting around.** The tree on the left lists every node and its deviations, with how
many each node has started. Type in its filter box and press Enter to go to the first
match; the arrow keys move through the tree. The node's header stays in view while the
causes scroll, and its arrow folds it to one line.

**Risk ratings.** Click **Rate** on a cause, then click a square of the grid or type the
severity and likelihood codes, such as `4` then `C`. **Study setup** changes the matrix
itself: levels, names, colours, ranks, categories and rating columns. It can be saved to a
`.hazmatrix` file and loaded into another study.

**Your own worksheet.** **Study setup**, then **HAZOP**: rename, drag to reorder, resize or hide
columns, add your own words and pick-list columns, add boxes to each node, and edit the
node types, guidewords and parameters. **Save or load** puts the whole setup, without any of
the study's words, in a `.hazsetup` file for the next study. On the sheet, every action has
a button: **Add cause**, **⋯** and the action bar on each row, **Add node** and **Add deviation**.

**Reports.** **Report** shows the pages as you choose them: which sections, in what order,
which columns and nodes, the cover details, paper, margins, colour, header, footer and
logo. Import a Word file to take its headings, words, header and logo, or a PDF to use as
letterhead. **Export PDF** saves what you see. **Export study file** saves the whole study
to open in Hazwright on another PC.

**Room view.** A second window for the projector, light by default with a **Dark** button.
It shows the cause being discussed in your own columns, with everything recorded so far
below. **Freeze** (status bar or Ctrl+Shift+P) holds the picture while you tidy up.

**The window.** The bar along the bottom says whether your work is saved, how far the node
has got and whether the Room view is open. The **rows** button there switches between
compact and comfortable.

A study is one `.hazw` file (a SQLite database). To send it to someone else, use
**Export study file** (File menu, or Ctrl+Shift+S). The copy leaves out the edit history, so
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

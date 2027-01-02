# How Hazwright is divided

```mermaid
flowchart LR
  Prep --> Worksheets
  Prep --> Checklists
  Prep <--> PID[P&IDs]
  Worksheets <-. optional .-> PID
  Worksheets --> Reports
  Checklists --> Reports
  PID --> Reports
  PID --> Room[Room view]
  Checklists --> Room
  Quality -. reads .-> Worksheets
  Quality -. reads .-> Checklists
```

The arrows show where information goes. Almost all of it travels through the study itself:
Prep writes the set-up into the study, and Worksheets reads it from there. That is why most
modules never mention each other in code.

## The screens (`ui/src`)

| Folder       | Its one job                                                                            | May also read                 |
| ------------ | -------------------------------------------------------------------------------------- | ----------------------------- |
| `prep`       | Everything before the workshop: new study, import, projects, columns, matrix, templates | `pid`                         |
| `worksheets` | Recording the analysis: HAZOP, LOPA, bowtie, other methods, registers                  | `pid`                         |
| `checklists` | Building and answering checklists                                                      |                               |
| `pid`        | Drawings: viewing, marking nodes, dropping pins                                        |                               |
| `reports`    | PDF, Word and Excel output, revalidation and action lists                              | `worksheets`, `checklists`, `pid` |
| `room`       | The projector window                                                                   | `checklists`, `pid`           |
| `quality`    | Finding gaps in a study, with the user's own checks                                    | `worksheets`, `checklists`    |
| `connect`    | Outside services the user turns on: AI and maintenance systems                         | `worksheets`                  |
| `study`      | What a study is: records, risk and LOPA sums, and `api.ts`, the only door to Rust      |                               |
| `shared`     | How things look and feel: buttons, menus, cells, colours, spacing                      | `study`                       |
| `app`        | The shell: opens studies, holds the current one, and puts the modules on screen        | everything                    |

Every module may use `study` and `shared`. `app/boundaries.test.ts` holds this table as a
rule and names the file that breaks it. To allow a new arrow, change the table here and in
the test together.

Facts that several screens show have one home. `study/study-details.ts` reads and saves the
client, site, facility, project number, team, facilitator and scribe, for Project, Prep, sessions,
Revalidation and the report's cover. `study/progress.ts` says when a deviation is done, for the study
tree, the Room view, the start screen, Project, Quality and the daily summary.
`study/sign-off.ts` holds who approved the study and tells whether it has changed since, for the Sign-off screen and the report's sign-off table.

`app/App.tsx` is the wiring: it keeps the open study and passes each module what it needs.
Work that crosses modules sits beside it in a file of its own, such as
`apply-ai-suggestion.ts`, `pha-from-pin.ts` and `first-sheet.ts` (what a new study without a HAZOP opens on).
The Sign-off screen sits there too: its line on what is unfinished (`unfinished.ts`) counts across
HAZOP, Quality, Methods and recommendations.

## The study file (Rust)

| Crate              | Its one job                                                                 |
| ------------------ | --------------------------------------------------------------------------- |
| `hazwright-core`   | The study file: every action, undo, history, crash recovery, encryption     |
| `hazwright-import` | Reading PHA-Pro, Open-PHA, Excel, Word and CSV into a plan the user checks  |
| `src-tauri`        | The window: file boxes, saved keys, the Room window, and calls to the other two |

An edit goes one way: a screen sends an `Action`, Rust saves it and answers with a small
patch, and `App` applies the patch. No screen writes to the file itself.

## The tests

| Where                        | What it covers                                                  |
| ---------------------------- | --------------------------------------------------------------- |
| `ui/src/**/*.test.ts`        | Rules, sums, report contents and the module boundaries          |
| `crates/*/tests`             | The study file and the importers                                |
| `tests/*-app.mjs`, `app.mjs` | The real program, driven through its window by `run-app-tests.mjs` |
| `tests/STRESS.md`            | Slow tests that try to break it, run by hand                    |

## Where the code does not match the owner's sketch yet

- **Quality** may read checklists, but it has no checks on them yet.
- **Prep to Checklists.** Checklists are still set up on the Checklists screen, not in Study setup.
- **Room view** also shows the worksheet row being discussed. The sketch has no arrow for that; it reads the row from the study, not from `worksheets`.

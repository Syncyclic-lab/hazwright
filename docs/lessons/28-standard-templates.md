# 28. Standard templates, and a choice before every study

**Goal.** A new study starts from a published way of working, or deliberately from
nothing. Nothing is picked for you.

**Files.** New: `crates/hazwright-core/src/standard.rs`, `ui/src/standard.ts`,
`standard.test.ts`, `NewStudy.tsx` and `new-study.scss`. `App.tsx`, `Welcome.tsx`,
`api.ts` and `main.rs` changed.

## 1. The templates (`standard.rs`)

A template is only a setup, the same three parts Study setup edits. Each function
returns a `HazopSetup` or a `LopaSetup`, usually the default with a few things
changed, so the compiler checks every field.

| HAZOP | What it sets up | Follows |
| --- | --- | --- |
| Equipment deviations | Node types (vessel, line, pump, exchanger, reactor, column) with ready deviations | CCPS, Guidelines for Hazard Evaluation Procedures |
| Guideword | Eleven guidewords, plus "Action allocated to" and "Comments" columns | IEC 61882 |
| Procedure | One node per step: two guidewords, or seven for a critical step | The two and seven guideword method (Bridges) |
| Blank | The four built-in columns and nothing else | |

| LOPA | What it sets up | Follows |
| --- | --- | --- |
| Harm to people | Ignition, presence and fatality factors; four layer checks | CCPS LOPA |
| Loss of containment | Enabling conditions only, and no dike, which acts after a release | CCPS, on enabling conditions and conditional modifiers |
| SIL determination | The layers ahead of a safety function, with its tag and SIL recorded | IEC 61511-3 |
| Blank | Empty lists and no checks | |

These are written from published summaries and common practice, not copied from the
standards, and the frequencies and PFDs are example values. A team should check both
against its own rules. All templates use the same starting risk matrix.

`standard_setup` joins one of each into the text of a setup file. From there it takes
the road of lesson 24, `create_with_setup`, and passes the same checks as a file of
your own.

**Run it.** `cargo test -p hazwright-core --test hazop`

## 2. The choice (`standard.ts`, `NewStudy.tsx`)

Every way of making a study (the button, Ctrl+N, the File menu, Ctrl+K) now opens one
dialog. `startFrom` answers with nothing until a HAZOP and a LOPA template (or one of
your own setup files) and the way of writing LOPA numbers from lesson 27 are chosen, and
**Create study** stays off until then. `withNumbers` puts that last choice into the setup
text, so it is where the study begins and not a change that Undo can take back. One of
your own templates starts the choice on what it already says.

**Run it.** `npm test`, then `npm start`

**You should see** the dialog after **New study**, with nothing chosen. Pick **Guideword
HAZOP**, **Harm to people** and **Probabilities**, create the study, and the sheet has an **Action
allocated to** column.

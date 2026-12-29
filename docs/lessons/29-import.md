# 29. Bring in an old PHA, to update it

**Goal.** A revalidation starts from the last study. Choose a file from another PHA
program, or a spreadsheet, check how it was read, and get a new Hazwright study holding
it, with the old column layout.

**Files.** New: the `crates/hazwright-import` crate, `crates/hazwright-core/src/import.rs`,
`ui/src/ImportScreen.tsx`, `import.ts`, `import.test.ts`, `import.scss` and `tests/import-app.mjs`.
`main.rs`, `api.ts`, `App.tsx`, `Welcome.tsx` and `NewStudy.tsx` changed.

## 0. What can be read

Hazwright reads native **PHA-Pro** (`.pha`) and **Open-PHA** (`.opha`) studies directly—including
their risk matrix, nodes, deviations, causes, consequences, safeguards, recommendations, and
ratings—and reads worksheet exports from PHA-Pro (Word, Excel, CSV, XML) and PHAWorks or other
tools (Excel, Word, CSV, HTML).

| File                                       | How it is read                       | Tried on                                                                        |
| ------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------- |
| PHA-Pro study (`.pha`)                     | Directly (OLE `/CONTENTS` + MD5)     | Real PHA-Pro studies (nodes, deviations, causes, safeguards, recs, risk matrix) |
| Open-PHA study (`.opha`, not encrypted)    | Directly                             | Public sample studies, which are thinly filled in                               |
| Word (`.docx`)                             | Column matching                      | Real PHA-Pro worksheet exports and made-up files                                |
| Excel (`.xlsx`, `.xlsm`), CSV, XML         | Column matching / PHA-Pro XML        | Made-up files only                                                              |
| Web page (`.html`), Excel 2003 XML         | Column matching                      | Made-up files only                                                              |
| `.xls`, `.xlsb`, `.ods`                    | Column matching                      | Not tried                                                                       |
| PHAWorks project files, PDF                | Not read                             | Export to one of the formats above                                              |
| Encrypted or password-protected files      | Not opened, on purpose               | Turn protection off in the program that made the file                           |

Ratings and LOPA from Open-PHA were tried on a made-up study only, because the public
samples leave them empty. **Always compare the new study with the original.**

Two rules shape the code. **Nothing is guessed silently**: every guess is on screen and
can be changed. **Nothing is dropped silently**: words with no place in the study go
into an import report.

## 1. One door into the study (`import.rs`)

The importer must not write to the database itself. It hands the core an `Imported`:
ordinary records, plus the matrix, HAZOP and LOPA settings they need.
`Study::create_imported` makes the study, applies the settings with the same actions the
setup screen uses (so they are checked the same way), adds the records, and empties the
undo history. If anything fails, no file is left behind.

The settings go in first. Changing the columns afterwards would sweep away the values
just put in them.

**Run it.** `cargo test -p hazwright-core`

## 2. What kind of file is it? (`read.rs`, `read/`)

The first bytes of a file say more than its name. A zip holding `word/document.xml` is a
Word file, `{` with a list of `Nodes` is Open-PHA, `<` is a web page or Excel XML, and so
on. Programs often name an HTML page `.xls`, and this reads it anyway.

Every reader turns its file into the same thing: tables of words.

- `excel.rs` uses the `calamine` crate. A merged cell's words are copied to each row it
  covers, because "No flow" merged over three causes applies to all three.
- `delimited.rs` works out the separator and the character set.
- `word.rs` unzips the file and walks its XML. A "Node:" paragraph above a table is kept
  as the first row of that table.
- `markup.rs` reads HTML tables, including merged cells, and Excel XML.

Comments, drawings and tracked changes are not read, and the person is told so.

## 3. Guess the columns (`columns.rs`)

For each column there is a **role**: node, deviation, cause, consequence, safeguards,
severity, and so on. A list of headings that programs and teams use gives the first
guess. "Possible Causes" and "Initiating Event" both mean cause.

Ratings need one more step, because a sheet often has two columns headed **S**. A word
such as "unmitigated" or "residual", in the heading or the row above, settles it. Failing
that, the first of the pair is without safeguards.

A heading the list does not know becomes a column of the team's own, under its own name.

**Run it.** `cargo test -p hazwright-import --lib`

## 4. Turn rows into a study (`tabular.rs`, `build.rs`)

The heading row is the row, among the first 40, that names the most different things and
includes a cause, consequence or safeguard. Then each row is read:

- A **banner** row such as `Node: 1. Feed line` or `Deviation: No flow` sets what the
  rows below belong to.
- An empty node or deviation cell means "the same as above".
- A row with only safeguards carries on the cause above it.
- Several lines in a safeguard box are several safeguards.

`build.rs` adds the records. The same node, safeguard or recommendation written twice
becomes one record used twice, which is how Hazwright already stores shared safeguards.

A rating is used only when its words are exactly a level's code or name. "4" and "Major"
match; "Very bad" does not. It is kept as written, and the screen lets the person pick
the level. A risk rank in the file is compared with what the matrix gives. Where they
differ, the file's ranks are kept in a column beside it.

The layout follows the source: its headings and their order, and a **Review** column
(still valid, changed, no longer applies, new) for the revalidation.

## 5. Open-PHA and PHA-Pro (`openpha.rs`, `phapro.rs`)

A `.opha` file is JSON, so no columns need matching. `openpha.rs` walks nodes,
deviations, causes and consequences, then builds the risk matrix from the study's own
likelihoods, severities and ranks, and LOPA sheets where the study asked for LOPA.

It also lists every field it did not use, including fields it has never heard of, so a
newer version of Open-PHA cannot lose words unnoticed.

An encrypted file is refused with a message. Hazwright does not try to decrypt it.

A native PHA-Pro `.pha` file is an OLE2 compound file holding `/CONTENTS` and `/MD5SUMS`,
detected before Excel `.xls` on the `D0 CF 11 E0` signature. `phapro.rs` checks the
`/CONTENTS` MD5 trailer, decodes the study's linked tables via `LINKAGE`, and imports
the risk matrix (severities, likelihoods, consequence categories, ranks, and grid cells),
nodes (with drawings, design conditions, and comments), deviations, causes, consequences,
safeguards, recommendations, remarks, and category-routed ratings. It also reads PHA-Pro
XML exports, recording any unrecognised elements in the import report.

## 6. Say what happened (`report.rs`, `lib.rs`)

`preview` reads a file with the person's choices and returns the counts, the warnings,
the first 100 causes and everything left out. `create` does the same work again, makes
the study, and writes **Study import report.txt** beside it. The source file is only
ever read.

**Run it.** `cargo test -p hazwright-import`

## 7. The screen (`ImportScreen.tsx`, `import.ts`)

**Import an existing PHA** is on the start screen, in the File menu and in Ctrl+K. After
the file, it asks the same question as a new study: what to start from. The template
gives the risk matrix and LOPA settings that the file does not bring, including how LOPA
numbers are written (lesson 27).

The review screen holds no study logic. Each choice changes the **plan** (`import.ts`),
and the plan is sent back to Rust, which returns a new preview. Changing a column on one
sheet changes the other sheets with the same headings.

`main.rs` has the two commands, `import_preview` and `import_create`.

**Run it.** `npm test`, then `npm start`.

**You should see** **Import an existing PHA** on the start screen. Choose
`crates/hazwright-import/tests/fixtures/worksheet.xlsx`. It shows 4 causes and warns
that one rating matches no level. Press **Create study**.

## 8. Test the real program (`tests/import-app.mjs`)

This drives the built program as lesson 7 does. The file boxes belong to Windows or
Linux, not to the page, so on Linux the test types into them with `xdotool`.

```
npm run tauri build -- --no-bundle
xvfb-run -a node tests/import-app.mjs
```

The sample files come from `tests/fixtures/make.py`. Every word in them is made up.

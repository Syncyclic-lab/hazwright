# 30. A report builder

**Goal.** Turn the whole study into a PDF the company is happy to send, with as
little work as possible: open **Report**, look at the pages, press **Export PDF**.
Companies can start from their own Word file or PDF letterhead.

**Files.**

| File | What it does |
|---|---|
| `crates/hazwright-core/src/report.rs` | Stores the layout in the study |
| `ui/src/report.ts` | Reads the layout on the screen side |
| `ui/src/report-content.ts` | Study to headings, paragraphs and tables |
| `ui/src/report-pages.ts` | Those, laid out on pages |
| `ui/src/report-pdf.ts`, `report-worker.ts` | Pages to a PDF |
| `ui/src/report-import.ts` | Word and PDF templates to a layout |
| `ui/src/ReportScreen.tsx`, `report-preview.tsx`, `report.scss` | The screen |
| `src-tauri/src/main.rs` | `save_pdf`, which writes the bytes to disk |

Install the new libraries with `npm ci`:

| Library | Job |
|---|---|
| `pdf-lib`, `@pdf-lib/fontkit` | write a PDF, with our own font inside it |
| `pdfjs-dist` | draw a PDF on screen |
| `fflate` | open a `.docx`, which is a zip file |
| `@ibm/plex-sans` | the font files |

Nothing goes online. All of it runs on your computer.

## Step 1. Keep the layout in the study (`report.rs`)

The layout is one more setup record, like the risk matrix, so it gets saving, Undo
and setup files without new code. There are three kinds of record:

| Record | Holds | In a setup file |
|---|---|---|
| `setup:report` | paper, margins, colour, header, footer, sections | yes |
| `setup:report-details` | client, revision, team: facts about *this* study | no |
| `setup:picture:<n>` | the logo or letterhead file, as text (base64) | yes |

The split matters. A company saves its setup once and loads it into the next
study. Its layout should travel; the last client's name must not.

A picture that the layout stops using is removed in the same step, so a study sent
to someone never carries a file that the screen does not show.

The screen changes the layout only through `ReportEdit`:

```rust
Set { option, value }             // one page or style choice
SetSection { id, field, value }   // one thing about one section
AddSection, RemoveSection { id }, MoveSection { id, to }
Column { id, on }                 // print a worksheet column or not
Picture { slot, picture }         // the logo or the letterhead
Detail { key, value }             // one cover detail
Replace { setup, pictures }       // a whole layout, from a template
```

## Step 2. Study to blocks (`report-content.ts`)

A report is built in two halves. The first half knows about HAZOP and nothing about
paper. It returns a list of blocks:

```ts
export type Block =
  | { type: 'cover'; ... }
  | { type: 'contents'; title: string }
  | { type: 'heading'; text: string; level: 1 | 2 }
  | { type: 'text'; text: string }
  | { type: 'table'; widths: number[]; head?: string[]; rows: Row[] }
  | { type: 'page' };
```

It reuses `ratingOf`, `assess`, `sumOf` and the HAZOP `layout`, the same functions
the screens use, so a number in the report cannot disagree with the screen. A team's
own columns appear because they come from `layout`.

Causes are numbered `node.deviation.cause` (`1.2.1`). Each safeguard and
recommendation gets one number (`S3`, `R2`) however many causes use it, and the
registers list every one of those causes.

## Step 3. Blocks to pages (`report-pages.ts`)

The second half knows about paper and nothing about HAZOP. It is given a function
that measures words, and returns a list of things to draw on each page. Because it
needs no PDF library, a test can check it with a pretend measure.

The rules it follows:

1. Words wrap to the width of their cell. A word too long for a line is cut.
2. A table that reaches the foot of a page turns over and repeats its column titles.
3. A row moves to the next page whole. Only a row taller than a page is cut.
4. A heading, or a deviation's title row, is never left alone at the foot of a page.
5. The contents page gets its room first and its page numbers last.

## Step 4. Pages to a PDF (`report-pdf.ts`)

`pdf-lib` draws each item. PDF counts upwards from the bottom of the page and our
layout counts down from the top, hence `height - item.y`.

The fonts are embedded in the file, so the report looks the same on any computer. A
letter the font does not have becomes `?` rather than stopping the export.

Building takes a few seconds for a study of thousands of causes, so it runs in a
*web worker* (`report-worker.ts`), a second thread. The screen stays usable.

## Step 5. The preview (`report-preview.tsx`)

The preview is not an imitation. It builds the real PDF and draws it with pdf.js.
What you see is what is saved, letterhead included. Only pages near the part you
are looking at are drawn.

## Step 6. Templates (`report-import.ts`)

The two kinds of file give very different things.

**Word.** A `.docx` is a zip of XML files. `fromWord` unzips it and reads:

* headings, which become sections in the same order, with the text under them
* a heading that says HAZOP, LOPA, risk matrix, recommendations and so on, which
  gets the study's tables under it (or write `{{hazop}}`, `{{matrix}}` and so on)
* the text before the first heading, which goes on the cover
* the header and footer, the logo, paper size, margins and heading colour

It does not keep Word's fonts, text boxes or table styling.

**PDF.** A PDF is ink on a page, not headings and paragraphs, so it cannot be
edited. It is kept as a letterhead and drawn under the report: its first page under
the cover, its second (if there is one) under the other pages.

## Step 7. Saving the two files

**Export PDF** asks where to save, builds the PDF and sends the bytes to
`save_pdf` in Rust as they are. Rust writes only names ending in `.pdf`.

**Export study file** is the old **Save a copy** under a name that says what it is
for. It is the whole study, its setup and its report layout in one `.hazw` file,
without the undo history. **Open a study** brings it back on any PC.

## Step 8. Check it

```
cargo test -p hazwright-core --test report   # what is stored
npm test                                     # blocks, pages, PDF and templates
npm run tauri build -- --no-bundle
node tests/report-app.mjs                    # the real program (Linux)
```

The app test needs `pdftotext` (the `poppler-utils` package) to read the PDF it
exports.

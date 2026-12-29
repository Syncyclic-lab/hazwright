# Hazwright v2 PHA Platform — Master Architecture & Checkpoint Ledger

> **Status:** Wave 1 & Wave 2 complete · Wave 3 pending · **Last updated:** 2026-12-29 · **Owner:** `@architect` (ledger) / `@coordinator` (waves)

---

## 0. Resume Instructions (Token-Resilient Session Handoff)

If a session runs out of context or restarts mid-build, follow these exact steps to resume with zero lost work:

1. **Inspect current state:**
   ```bash
   git status -sb
   git log -n 10 --oneline
   ```
2. **Run baseline checks** to see what is already green:
   ```bash
   cargo test --workspace
   npx vitest run --root ui
   npx tsc --noEmit -p ui
   ```
3. **Read Section 6 (Master 8-Epic Checkpoint Ledger)** below and find the first unchecked (`- [ ]`) items in the active wave:
   - **Wave 1** items are isolated files (new UI modules + `hazwright-import/src/phapro.rs`). They can be implemented or verified in parallel without touching `App.tsx`, `api.ts`, `NewStudy.tsx`, `hazwright-core`, or `src-tauri`.
   - **Wave 2** wires all Wave 1 modules into `crates/hazwright-core` (`setup:*` records + `Action` variants), `src-tauri/src/main.rs` (`ai_request`, `read_binary_file`), and `ui/src/{api.ts,import.ts,NewStudy.tsx,App.tsx}`. Follow Sections 4 & 5 strictly so Rust and TypeScript JSON shapes match 1:1.
   - **Wave 3** runs full verification (`cargo test`, `cargo clippy -- -D warnings`, `vitest`, `tsc`, `npm run ui:build`, Selenium/e2e app tests), fixes integration findings, and updates checkboxes here.
4. **Update checkboxes** (`- [ ]` → `- [x]`) in Section 6 as each item is verified and committed. Never delete completed history from this file.

---

## 1. Architectural Vision & Core Invariants

Hazwright v2 expands Hazwright from a HAZOP/LOPA recorder into a unified, offline-first **PHA Platform** (Projects Hub, Study Modes, P&ID PDF Studio, Customizable Checklists, Interactive Bowties, Non-HAZOP Methodologies + Custom Builder, Forced PHA-Pro Importer, and BYO Local/API AI) while preserving every v1 safety guarantee:

1. **Single-File `.hazw` Durability:** Every v2 study-level data structure lives inside the existing SQLite `record` table as a `Kind::Setup` row (`id = "setup:<name>"`, JSON in `detail`), read/written via `setup::read` and `setup::write` inside `Study::step`.
   - **No SQLite schema migration required** (`FILE_VERSION` stays `2`).
   - **Automatic crash safety** (`WAL` + `synchronous=FULL` + `locking_mode=EXCLUSIVE` + `leftover.rs` stamps).
   - **Automatic instant save & Undo/Redo** via `history` patches.
2. **Clean `.hazsetup` Template Isolation:** In `crates/hazwright-core/src/template.rs`, `Study::setup_file()` exports reusable study *rules* (`matrix`, `hazop`, `lopa`, `report`) and explicitly excludes study-specific data (`report::DETAILS`, `governance::NAME`). Wave 2 **must** also exclude `project`, `pid`, `checklists`, `bowties`, and `methodologies` from `.hazsetup` (checklists and methodologies have their own portable `.hazcheck` / `.hazmethod` JSON template formats).
3. **Nullable Patch Hygiene:** Whenever a Rust patch struct allows clearing an optional string field (e.g., `nodeId`, `linkedScenarioId`), use the `some_nullable` deserializer (`Option<Option<String>>`) established in `crates/hazwright-core/src/governance.rs` and send `null` (never `undefined`) from TypeScript so `JSON.stringify` preserves clear intent.
4. **Offline-First & Privacy-First AI:** Zero background network calls. AI requests only execute when the user explicitly configures a local (Ollama / LM Studio) or remote API provider and clicks **Run**, with a mandatory **Review-Before-Apply** step.
5. **Single-Screen & Split-Screen P&ID Workflow:** P&ID-based PHA must work comfortably on a single laptop screen (Full P&ID, Split Screen with side-by-side HAZOP worksheet, or Jump to Full Worksheet with a one-click *"← Return to P&ID"* banner restoring `{ docId, page, x, y, zoom }`) without requiring a projector or second monitor.

---

## 2. `Syncyclic-lab/pid-editor` Inspection & P&ID Studio Integration Plan

Inspected `https://github.com/Syncyclic-lab/pid-editor` (`ARCHITECTURE.md`, `docs/superpowers/plans/2026-12-07-pha-workspaces.md`, `docs/superpowers/specs/2026-12-07-pha-redline-live-design.md`, `src/pha/*`, `src/pid/layers.ts`, `src/io/pdf/pdfjs.ts`).

### Key `pid-editor` Modules Audited
| Area | Key Files in `pid-editor` | Core Pattern |
| :--- | :--- | :--- |
| **PHA Register & Node Styles** | `src/pha/register.ts`, `src/pha/styles.ts`, `src/pha/persistence.ts` | `NODE_MAX = 60`; deterministic **15 high-contrast colors × 4 linetypes** (`CONTINUOUS`, `DASHED`, `DOT`, `DASHDOT`), deliberately omitting red (`#e0201b`) so red is reserved exclusively for redlines. Per-node style override supported. |
| **PHA Workspaces & Toolbars** | `src/pha/workspace.ts`, `src/pha/tool-lists.ts`, `src/pha/prep.ts` | Workspace switch (`Edit \| PHA Prep \| PHA Update`). `STAYING_TOOLS` keep the active markup tool armed across clicks until switched. `PickScope` prevents Prep/Redline tools from ever altering or deleting underlying drawing geometry. |
| **Node & Redline Tools** | `src/pha/tools.ts`, `src/pha/ink.ts`, `src/pha/note.ts`, `src/pha/tag-card.ts`, `src/pha/redline-symbol.ts`, `src/pha/symbols.ts`, `src/pha/work.ts` | All tools work purely by points/windows so they work identically on **raster scans and vector PDFs**. Layer separation: `PHA-NODES` (line highlight width 3.5 mm @ 0.45 opacity; area hatch @ 0.18 opacity + outline @ 0.85 opacity; boundary flags & labels), `REDLINE` (`#e0201b` clouds, add lines, cross-outs, leader notes, ISA valve/instrument/equipment redline symbols, R-/C- tag bubbles), `PHA-WORK` (non-plotting working checkboxes & memos). Tag card: `Enter` repeats last R-/C- tag; `Esc` leaves markup untagged. |
| **P&ID Layers** | `src/pid/layers.ts` | Standard P&ID layer discipline (`PROCESS`, `PROCESS-MINOR`, `UTILITY`, `EQUIPMENT`, `VALVES`, `INSTRUMENT`, `SIGNAL`, `TEXT`, `LINE-TAGS`, `REVISION`, `BORDER`, `UNDERLAY`). |
| **PDF Rendering & Sets** | `src/io/pdf/pdfjs.ts`, `src/sheets/{manager,store,navigator,titleblock}.ts` | Lazy `pdfjs-dist` ESM loader with `pdfjs-dist/build/pdf.worker.min.mjs?url`. Source PDF stored once (not duplicated per sheet); multi-page sheet navigation with title-block metadata extraction. |
| **Live Group View** | `src/live/{protocol,transport,host,viewer}.ts` | Peer-to-peer WebRTC (Trystero) read-only viewer with 150 ms op batching & follow-scribe view sync. |

### Exact Patterns Hazwright P&ID Studio Integrates (and What Stays Out of Scope)
1. **Adopt in Hazwright P&ID Studio (v2):**
   - **Non-destructive layered SVG overlay over `pdfjs-dist` canvas**, working identically on scanned and vector P&IDs.
   - **Normalized `0..1` page coordinates** for all markups, Quick Links, and PHA pins so overlays never drift across zoom levels or DPI changes.
   - **High-contrast Node Highlight palette** (`NODE_COLORS` from `pid-editor`, excluding red for redlines/clouds) + translucent stroke/fill opacities (`~0.45` for pipe highlights, `~0.18` for areas).
   - **Focused PHA Prep & Redline toolset:** Select, Pan, Node Highlight (line/area), Flow Arrow (directional process flow), Revision Cloud, Callout/Leader Note, ISA/Equipment Tag, Off-Page Quick Link, and Pin Cause/Consequence.
   - **Layer visibility toggles:** `nodes`, `flow`, `tags`, `notes` (cleanly mapping `pid-editor`'s `PHA-NODES`, `REDLINE`, `TEXT`/`LINE-TAGS`, and `PHA-WORK` concepts to Hazwright's UI).
   - **Hazwright-native extensions beyond `pid-editor`:**
     - **Bookmarks & Off-Page Quick Links** with browser-style **Back / Forward** navigation history across multi-page P&ID sets.
     - **P&ID-Based PHA Pins** linked directly to Hazwright `nodeId` / `deviationId` / `scenarioId`, respecting a user preference (`defaultPinMode: 'cause' | 'consequence'`).
     - **Single-screen / Split-screen / Full-Worksheet-Return** flow (no projector needed).
2. **Explicitly Deferred (Out of Scope for v2):**
   - Full CAD DXF/DWG drafting engine (`src/io/cad/`, `src/features/modify/`), Auto-block symbol recognition (`src/autoblock/`), and Trystero P2P live viewer (`src/live/` — Hazwright already provides dual-window `Room view`; P2P sharing can be evaluated for v2.1).

---

## 3. Hazwright Existing Persistence & UI Architecture Audit

### Rust Core (`crates/hazwright-core/src/`)
| File | Role | Wave 2 Extension Point |
| :--- | :--- | :--- |
| `model.rs` | `Kind` enum (`Node`, `Deviation`, `Scenario`, `Link`, `Safeguard`, `Recommendation`, `Setup`, `Lopa`, `Layer`, `Modifier`), `Record`, `Values` (`BTreeMap<String, String>`), `clean()`, `match_key()`. | **No change needed** — all v2 feature stores use `Kind::Setup`. |
| `study.rs` | SQLite lifecycle (`APPLICATION_ID = 0x4841_5A57`, `FILE_VERSION = 2`), `Study::create`, `Study::open`, `Study::upgrade`, `Study::load`, `Study::tidy`, `Study::save_copy`. Calls `setup::seed(&self.db)` on create and upgrade. | **No change needed** — calling `setup::seed` automatically upgrades older `.hazw` files with missing v2 `setup:*` records! |
| `setup.rs` | `seed(db)` (`INSERT OR IGNORE` for every `setup:<name>`), `read<T>(step, name)`, `write<T>(step, name, settings)`. Currently seeds `matrix`, `hazop`, `lopa`, `report`, `report.details`, `governance`. | **Add 5 lines to `seed()`** for `project`, `pid`, `checklists`, `bowties`, `methodologies`. |
| `actions.rs` | `Action` tagged enum (`#[serde(tag = "do", rename_all = "camelCase")]`), `Study::apply`, `apply_in_step`, `Action::Batch` (up to 2,000 inner actions). | **Add 5 `Action` variants** (`Project`, `Pid`, `Checklists`, `Bowties`, `Methodologies`) + `label()` arms + `apply_in_step` dispatch. |
| `governance.rs` | Reference implementation for a complex `setup:*` domain (`NAME = "governance"`, `some_nullable`, `#[serde(default, rename_all = "camelCase")]`, `apply(step, edit)`). | **Blueprint** for Wave 2 `project.rs`, `pid.rs`, `checklists.rs`, `bowties.rs`, `methodologies.rs`. |
| `template.rs` | `.hazsetup` export (`Study::setup_file`) and import (`template::apply`). Excludes `report::DETAILS` and `governance::NAME`. | **Add exclusions** for `project::NAME`, `pid::NAME`, `checklists::NAME`, `bowties::NAME`, `methodologies::NAME` so study-specific data never leaks into `.hazsetup`. |
| `lib.rs` | Module declarations and `pub use` re-exports. | **Declare & re-export** the 5 new `setup:*` modules. |

### Tauri Backend (`src-tauri/`)
| File | Role | Wave 2 Extension Point |
| :--- | :--- | :--- |
| `src-tauri/Cargo.toml` | Workspace deps (`tauri = 2`, `tauri-plugin-dialog = 2`, `percent-encoding = 2`, `window-vibrancy` on Windows). No HTTP client yet. | **Add `ureq` (or `reqwest` with `rustls-tls`) + `serde`/`serde_json`** for `ai_request`. (`ureq` with `rustls` keeps binary size and compile time minimal inside `spawn_blocking`.) |
| `src-tauri/src/main.rs` | `Current(Mutex<Option<Study>>)`, 20 commands (`start`, `create_study`, `open_study`, `apply`, `undo`, `redo`, `save_draft`, `save_copy`, `save_bytes`, `save_pdf`, `save_setup`, `read_setup`, `export_matrix`, `import_matrix`, `open_room`, `backdrop`, `missing_files`, `standard_setup`, `import_preview`, `import_create`). | **Add & register** `ai_request` and `read_binary_file` (see Section 5). |

### Frontend (`ui/src/`)
| File | Role | Wave 2 Extension Point |
| :--- | :--- | :--- |
| `ui/src/api.ts` | Single IPC boundary (`Action` union, `api.*` invoke wrappers, `room.*` events, file dialog filters). | Add 5 `Action` union members, `api.aiRequest`, `api.readBinaryFile`, `api.pickPdfFiles`, `api.pickChecklistFile` / `api.pickMethodFile` (or use existing dialog helpers). |
| `ui/src/import.ts` | `IMPORT_FILES` dialog filter list. | Add `phapro`, `pha`, `mdb`, `accdb`, `phax` to `IMPORT_FILES`. |
| `ui/src/NewStudy.tsx` | New study dialog (HAZOP template, LOPA template, LOPA number style, own `.hazsetup` templates). | Add **Study Mode** picker (`HAZOP + LOPA`, `HAZOP Only`, `LOPA Only`, `P&ID-Based PHA`, `Checklists Only`, `Bowtie Only`, `Risk Assessment (TRA/What-If/FMEA/SWIFT)`) that seeds `setup:project` on creation. |
| `ui/src/App.tsx` | Main shell, `View` union (`hazop \| lopa \| registers \| quality \| governance \| report \| setup`), header nav, action queue (`send`), keyboard shortcuts, `StatusBar`. | Expand `View` to include `projects \| pid \| checklists \| bowties \| methodologies`; filter header nav buttons via `projectOf(study.entries).enabledModules`; add Split-Screen P&ID + Return-to-P&ID banner; add `AiAssistant` slide-over trigger in header & `Ctrl+K` commands. |

---

## 4. Wave 2 Unified Rust `setup:*` JSON Record Contract (Implemented)

Every v2 feature persists in one `Kind::Setup` record inside the `.hazw` SQLite file via the unified validated `Action::SetSection { section, json }` path (`{"do":"setSection","section":"...","json":"..."}`) in `crates/hazwright-core/src/{actions.rs,setup.rs}` (`FILE_VERSION` stays `2`).

| Record ID | Allowlisted `section` | Default Seed (`setup::seed`) | Max JSON Cap | Undo Label | `.hazsetup` Export | Primary Data Stored in `record.detail` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `setup:project` | `"project"` | `"{}"` | 4 MB | `"edit project"` | Excluded | `ProjectConfig`: `projectId`, `projectName`, `projectCode`, `client`, `site`, `facility`, `studyMode`, `enabledModules`, `linkedFiles[]`, `notes`. |
| `setup:pid` | `"pid"` | `{"version":1,"documents":[],"markups":[],"bookmarks":[],"quickLinks":[],"pins":[],"defaultPinMode":"cause","layers":{"nodes":true,"flow":true,"tags":true,"notes":true}}` | 16 MB | `"edit P&ID"` | Excluded | `PidStudioData`: `documents[]`, `markups[]` (normalized 0..1 `points`), `bookmarks[]`, `quickLinks[]`, `pins[]`, `defaultPinMode`, `layers`. |
| `setup:checklists` | `"checklists"` | `{"checklists":[]}` | 4 MB | `"edit checklists"` | Excluded | `ChecklistsData`: `checklists[]` (`sections[]`, `questions[]` with `type`, `choices?`, `answer`, `status`, `evidence`, `notes`, `priority`, `recommendationText?`, `promotedItemId?`, `linkedNodeId?`). |
| `setup:bowties` | `"bowties"` | `{"diagrams":[]}` | 4 MB | `"edit bowties"` | Excluded | `BowtieData`: `diagrams[]` (`hazard`, `topEvent`, `linkedNodeId?`, `linkedScenarioId?`, `linkedLopaId?`, `threats[]`, `consequences[]`, `barriers[]` with `degradationFactors[]`). |
| `setup:methodologies` | `"methodologies"` | `{"assessments":[]}` | 4 MB | `"edit risk assessment"` | Excluded | `MethodologiesData`: `studyMode?`, `assessments[]` (`schema: MethodologySchema`, `groups[]`, `rows[]` with `cells` and `riskValues`). |

### Implemented Contract Rules
1. **Validated Generic Persistence (`Action::SetSection` + `setup::write_section`):** Rejects non-allowlisted section names, invalid JSON, non-object JSON roots, and payloads exceeding the per-section byte cap (`16 MB` for `pid`, `4 MB` for the other 4). Writes through `setup::write` inside `Study::step` for atomic SQLite durability and automatic Undo/Redo.
2. **`.hazsetup` Template Exclusion (`template.rs`):** All 5 v2 section names are excluded from `Study::setup_file()` so study-specific data never leaks into `.hazsetup` files.
3. **Size Safety on `setup:pid`:** `sanitizePidStudioForSave` skips inline base64 whenever `filePath` is present and enforces a 4 MB inline cap for browser/in-memory PDFs.
4. **Migration from `setup:governance` Checklists:** `ChecklistsScreen` uses `migrateFromGovernance()` to pull legacy governance checklists into `setup:checklists` cleanly without data loss.

---

## 5. Wave 2 Tauri Command Contract (`src-tauri/src/main.rs`) (Implemented)

### 5.1 `ai_request` — CORS-Free Local & API AI Transport
Implemented with `reqwest` `0.13` (`default-features = false`, `features = ["native-tls", "charset", "system-proxy"]` — Schannel on Windows, OpenSSL on Linux):

```rust
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHttpRequest {
    pub url: String,
    pub method: String,                  // must be "POST"
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHttpResponse {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

#[tauri::command]
async fn ai_request(request: AiHttpRequest) -> Answer<AiHttpResponse>
```

**Security & Reliability Guards:**
- Allow **only** `http://` and `https://` URLs and `POST` method.
- 120 s timeout, 10 MB streaming response body cap, zero header/API-key logging.
- Returns non-2xx HTTP responses inside `Ok(AiHttpResponse { status, ok, body })` so the TS parser surfaces provider error messages cleanly.

### 5.2 `read_binary_file` & Expanded `save_bytes`
```rust
/// Reads a local `.pdf` file (100 MB cap, metadata + bounded `.take()`) and streams
/// raw bytes to the WebView as ArrayBuffer/Uint8Array via `tauri::ipc::Response`.
#[tauri::command]
async fn read_binary_file(path: PathBuf) -> Answer<tauri::ipc::Response>
```
- `save_bytes` extension allowlist expanded to: `.pdf`, `.xlsx`, `.docx`, `.svg`, `.csv`, `.hazcheck`, `.hazmethod`.

### 5.3 UI IPC Wrappers (`ui/src/api.ts` & `web/api.ts`)
```ts
pickPdfFiles: () => open({ filters: [{ name: 'PDF drawings', extensions: ['pdf'] }], multiple: true }),
readBinaryFile: (path: string) => invoke<ArrayBuffer>('read_binary_file', { path }).then((buf) => new Uint8Array(buf)),
aiRequest: (request: AiHttpRequest) => invoke<AiHttpResponse>('ai_request', { request }),
```

---

## 6. Master 8-Epic Checkpoint Ledger

### Epic 1 — Master Architecture & Checkpoint Ledger (`@architect`)
- [x] **Wave 1:** Inspect `Syncyclic-lab/pid-editor` PHA/PDF modules & audit Hazwright persistence/UI; author `docs/plans/v2-pha-platform.md` with resume protocol, `pid-editor` integration map, Rust `setup:*` contract, and Tauri command specs. (Committed at `4c3cf88`)
- [x] **Wave 2:** Update contract details to document the implemented `Action::SetSection` path, `reqwest 0.13` `ai_request`, `read_binary_file`, and expanded `save_bytes`, and mark Wave 1 & Wave 2 complete.
- [ ] **Wave 3:** Final checkbox audit before v2 sign-off.

### Epic 2 — Forced Conversion of PHA-Pro Files (`@phapro-import`)
- [x] **Wave 1:** Implement `crates/hazwright-import/src/phapro.rs` (Jet 3/4/ACE binary page reader + structured fallback, XML/ZIP `.phax`, SQLite-backed `.phapro`/`.pha`), wire `Source::PhaPro` in `read.rs`/`lib.rs`, and pass unit/fixture tests in `crates/hazwright-import/tests/phapro.rs`. (Committed at `4c3cf88`)
- [x] **Wave 2:** Add `phapro`, `pha`, `mdb`, `accdb`, `phax` to `IMPORT_FILES` in `ui/src/import.ts` and update `ImportScreen.tsx` copy (`@v2-ui`).
- [ ] **Wave 3:** Verify `cargo test -p hazwright-import`, `cargo clippy -p hazwright-import --all-targets -- -D warnings`, and UI import smoke test.

### Epic 3 — Dedicated Checklists Section & Customizable Builder (`@checklists`)
- [x] **Wave 1:** Build `ui/src/{checklists.ts,ChecklistsScreen.tsx,checklists.scss,checklists.test.ts}` (Human Factors, Facility Siting, Previous Incidents, Blank templates; Answer vs Builder mode; `.hazcheck` export/import; `migrateFromGovernance`; promote to recommendation). (Committed at `4c3cf88`)
- [x] **Wave 2:** Seed & persist `setup:checklists` via `Action::SetSection` (`@v2-rust`, excluded from `.hazsetup`), wire `checklists` view, governance checklist migration, and recommendation promotion in `App.tsx` (`@v2-ui`).
- [ ] **Wave 3:** Round-trip persistence + Undo/Redo tests in Rust & UI, `vitest`, `tsc`, `ui:build`.

### Epic 4 — Sleek Interactive Bowtie Builder (`@bowtie`)
- [x] **Wave 1:** Build `ui/src/{bowtie.ts,BowtieScreen.tsx,bowtie.scss,bowtie.test.ts}` (CCPS/EI model, 1-click generate from HAZOP cause / LOPA sheet, deterministic non-overlapping SVG layout + standalone SVG export, zoom/pan canvas + right inspector). (Committed at `4c3cf88`)
- [x] **Wave 2:** Seed & persist `setup:bowties` via `Action::SetSection` (`@v2-rust`, excluded from `.hazsetup`), wire `bowtie` view and SVG export via `pickExportFile` / `saveBytes` in `App.tsx` (`@v2-ui`).
- [ ] **Wave 3:** Verify SVG well-formedness, Rust persistence + Undo/Redo, `vitest`, `tsc`, `ui:build`.

### Epic 5 — Study Modes & Non-HAZOP Methodologies + Custom Builder (`@methodologies`)
- [x] **Wave 1:** Build `ui/src/{methodologies.ts,MethodologyScreen.tsx,MethodologyBuilder.tsx,methodologies.scss,methodologies.test.ts}` (`StudyMode` + `enabledModules`, TRA/JSA, What-If, FMEA with live RPN, SWIFT, custom schema builder, `.hazmethod` export/import, CSV export). (Committed at `4c3cf88`)
- [x] **Wave 2:** Seed & persist `setup:methodologies` via `Action::SetSection` (`@v2-rust`, excluded from `.hazsetup`); add Study Mode selector in `NewStudy.tsx`; wire `methodologies` view & dynamic module visibility in `App.tsx` (`@v2-ui`).
- [ ] **Wave 3:** Verify HAZOP-only, LOPA-only, and Risk Assessment modes hide/show the right tabs, plus Rust persistence + Undo/Redo tests.

### Epic 6 — P&ID PDF Studio + `pid-editor` PHA Prep + Bookmarks/Quick Links + Single/Split-Screen PHA (`@pid-studio`)
- [x] **Wave 1:** Build `ui/src/{pid-studio.ts,PidStudioScreen.tsx,pid-studio.scss,pid-studio.test.ts}` (`pdfjs-dist` canvas + normalized 0..1 SVG overlay, node highlights, flow arrows, clouds, callouts, tags, layers, Bookmarks + Off-Page Quick Links + Back/Forward history, Cause/Consequence pin preference, Full / Split / Full-Worksheet-Return modes). (Committed at `4c3cf88`)
- [x] **Wave 2:** Seed & persist `setup:pid` via `Action::SetSection` (`@v2-rust`, 16 MB cap, excluded from `.hazsetup`); add `read_binary_file` Tauri command + `api.pickPdfFiles`; wire `pid` view, Split-Screen `Sheet` slot, `onCreatePhaFromPin`, and `<ReturnToPidBanner>` in `App.tsx` (`@v2-ui`).
- [ ] **Wave 3:** Verify multi-page PDF rendering, Quick Link jumps, pin-to-HAZOP creation, return-to-P&ID viewport restoration, and Undo/Redo.

### Epic 7 — Projects Hub & Unified Workspace (`@projects-ai` Part A)
- [x] **Wave 1:** Build `ui/src/{projects.ts,ProjectsScreen.tsx,projects.scss,projects.test.ts}` (`setup:project` `ProjectConfig`, `localStorage['hazwright.projects.v1']` multi-study registry, module toggles, linked files, progress rollup). (Committed at `4c3cf88`)
- [x] **Wave 2:** Seed & persist `setup:project` via `Action::SetSection` (`@v2-rust`, excluded from `.hazsetup`); wire `projects` view in `App.tsx`, `Welcome.tsx` integration, and `enabledModules` header navigation (`@v2-ui`).
- [ ] **Wave 3:** Verify mode switching, linked file tracking, and multi-study project persistence.

### Epic 8 — Bring-Your-Own Local & API AI Assistant (`@projects-ai` Part B)
- [x] **Wave 1:** Build `ui/src/{ai.ts,AiAssistant.tsx,ai.scss,ai.test.ts}` (Ollama, LM Studio, local OpenAI, Anthropic, OpenAI, Gemini, OpenRouter; injectable `AiTransport`; 7 structured PHA tasks; explicit prompt preview; Review-Before-Apply suggestion cards). (Committed at `4c3cf88`)
- [x] **Wave 2:** Add `ai_request` Tauri command in `src-tauri/src/main.rs` (`@v2-rust`) + `api.aiRequest` in `ui/src/api.ts`; mount `AiAssistant` panel in `App.tsx` (header `AI` toggle, `Ctrl+Shift+A`, `Ctrl+K`) and wire `onApplySuggestion` (`@v2-ui`).
- [ ] **Wave 3:** Verify mocked transport tests for all providers, zero-network-call offline invariant, and Tauri `ai_request` URL/size/timeout validation unit tests.

---

## 7. Wave 2 & Wave 3 Verification Checklist

Before declaring Hazwright v2 complete, all of the following must exit `0`:

- [x] `cargo test --workspace` — **121 passed, 0 failed, 17 ignored** (including 5/5 in `v2_setup.rs`)
- [x] `cargo clippy --workspace --all-targets -- -D warnings` — **0 warnings**
- [x] `npx vitest run --root ui` (`npm test`) — **33 test files passed, 253 tests passed**
- [x] `npx tsc --noEmit -p ui` — **0 errors**
- [x] `npm run ui:build` — **passed**
- [ ] `npm run test:app` (existing Selenium/e2e suites remain green)
- [ ] Clean up temporary `/tmp/pid-editor` clone if still present on disk.

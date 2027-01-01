# Design principles

What Hazwright is held to. The first part is the product owner's direction from
31 December 2026. The second is how the code and the build serve it.

## The product

1. **One tool for risk assessment.** HAZOP, LOPA, checklists, bowtie and other methods live in one study file.
2. **Easy to run and easy to prepare.** Both the workshop and the prep work before it must be quick and obvious. An action has a visible, labelled button first and a shortcut second.
3. **The user can make it theirs.** Columns, word lists, templates, matrices and rules are settings kept in the study, not code.
4. **Reports are fast and simple.** A useful report comes out with no set-up. Choices are there for those who want them.
5. **AI is available and optional.** Users connect their own AI service, and nothing leaves the PC unless they do. Microsoft Copilot is the next one to explore.
6. **No live sharing over the local network.** It was removed on purpose. The Room view is a second window on the same PC, for the projector.
7. **Ask before code writes.** Checks written as code run only after the user approves them. Nothing written by a check or by AI enters the study without the user's say.

## The code

1. **Each module owns one job.** The modules and the arrows between them are in [ARCHITECTURE.md](ARCHITECTURE.md), and a test enforces them.
2. **Modules meet in the study, not in each other.** If two of them need the same thing, move it to `study` or `shared`.
3. **A module never uses another module's screen.** Only `app` puts screens together.
4. **Split the working-out from the drawing.** Rules and sums go in plain `.ts` files that a quick test can reach. A `.tsx` file only shows them.
5. **One way to change a study.** Every edit is an `Action` applied in Rust. That gives undo, autosave, crash recovery and history to every feature for free.
6. **Say it once.** Before writing a helper, look for it. The app tests, for example, all share `tests/harness.mjs`.
7. **Remove what is not used.** Old code still has to be built, tested and reviewed.

## The build

**The whole GitHub `build` run stays under 5 minutes, and no check is dropped to get there.**
This is a goal for the code, not a time limit on the run: nothing is cut off. When a run gets
slower, find the work that is wasted and remove it.

1. **Build a thing once.** The Windows app tests drive the same exe people download. There is no special test build.
2. **Run independent work side by side.** Jobs run in parallel, and so do the app tests inside a job.
3. **App tests share nothing.** Each has its own ports, settings, screen and folder, so any of them can run beside any other.
4. **App tests wait for the program, never for the clock.** `app.pause()` lasts until every save has finished. A fixed wait fails as soon as a machine is busy.
5. **Fewer, larger Rust test programs.** Each file directly in `crates/*/tests` becomes a program that has to be linked. Add new tests to `tests/study/` instead.
6. **Test at the lowest level that can fail.** A rule gets a unit test that takes milliseconds. An app test is for what only the real window can show.
7. **Keep `src-tauri/src/main.rs` empty.** The shell is in `lib.rs`, which compiles beside the other crates. `main.rs` has to wait for all of them.
8. **When the run passes 5 minutes, fix that first.** The time of each app test is printed at the end of its log, and `npm run tauri build -- --no-bundle -- --timings` shows what the compiler spends its time on. A run is slower, at about 15 minutes, only after a dependency or build setting changes, while it refills its cache.

## Reviewing a change

- One purpose per pull request, inside one module where possible.
- Moving code and changing it go in separate commits, so that the reviewer reads only the change.
- Let the types, the boundary test and the app tests check what they can. Spend the review on whether the behaviour is right.

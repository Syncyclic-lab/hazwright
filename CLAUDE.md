# Working on Hazwright

Read these two before changing code:

- [docs/DESIGN-PRINCIPLES.md](docs/DESIGN-PRINCIPLES.md): what the product must be, and the rules every change is held to.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): which module owns what, and which may read which.

The short version:

- Put code in the module that owns it (`ui/src/<module>`). `ui/src/app/boundaries.test.ts` fails when a module reads one it should not.
- Something two modules need goes in `study` (what a study is) or `shared` (how the screen looks).
- Every change to a study goes through Rust as an `Action`, so that undo, autosave and history work.
- The GitHub `build` run must stay under 5 minutes, without dropping a check.

Checks, fastest first:

```
npx tsc -p ui                     # types
npm test                          # screens and rules
cargo test --workspace            # the study file and importers
cargo clippy --workspace --all-targets -- -D warnings
npm run tauri build -- --no-bundle && npm run test:app            # the real program
node tests/run-app-tests.mjs lopa-app                             # just one of those
```

`docs/lessons` records how the program was built. The file paths in it are from the time of
each lesson; the map in ARCHITECTURE.md is the current one.

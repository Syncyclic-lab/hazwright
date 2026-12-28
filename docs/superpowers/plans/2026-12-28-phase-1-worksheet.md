# Phase 1 plan: prove the worksheet

**Goal:** fast keyboard entry, reuse, undo and instant save, in a Windows program,
with the Room view chosen as part of the design.

**Spec:** the project charter (kept outside this repository). Kyle approved it on
28 December 2026 with these changes: Rust, and nothing about selling or licensing.

**Architecture:** a Rust core that owns the study file, a Tauri shell, and a
TypeScript screen using Carbon.

## Global constraints
- Works with no internet connection. Nothing is sent anywhere.
- At most one second of typing lost. Under 50 ms per edit at 10,000 rows.
- Every step is explained in `docs/lessons`.

## Not in this phase
Risk ranking, LOPA, quality checks, reports, import, spell-check beyond Windows' own,
paste of Excel blocks, find and replace, parking lot.

## Tasks
One commit and one lesson each: see `docs/lessons/README.md`.

## Review focus
1. Leaving a half-typed cell by switching programs.
2. Changing a safeguard that many causes share.
3. Opening the wrong file, or one already open.
4. Undo straight after typing.
5. A crash in the middle of a meeting.

## Still to measure
The 10x targets need timed trials of the other tools and real scribes.

# 15. LOPA that each team shapes for itself

**Goal.** Take one serious consequence, work out how often it would happen with the
protection in place, and compare that with how often the company can accept it. Let
each team set its own numbers, rules, words and extra boxes.

**Files.** New: `lopa.rs` and `tests/lopa.rs` in the core; `lopa.ts`, `lopa.test.ts`,
`LopaScreen.tsx`, `LopaSetup.tsx`, `lopa.scss` and `tests/lopa-app.mjs`. Changed:
`model.rs`, `actions.rs`, `setup.rs`, `template.rs`, `App.tsx`, `api.ts`, `saving.ts`. The code
was saved in several steps: `git log --oneline --grep "LOPA"` lists them.

## Step 1. The sum

```
events per year = how often the initiating event happens
                  x each conditional modifier (a chance from 0 to 1)
                  x each protection layer's PFD (the chance it fails when needed)
```

If that is no more than the **target frequency** for the consequence's severity, the
sheet meets its target. If not, the two divided give the risk reduction still
missing, which `needsFor` turns into words: up to 100 is a SIL 1 function, up to
1,000 is SIL 2, up to 10,000 is SIL 3.

All of it is in `ui/src/lopa.ts`, with no screen and no file, so `lopa.test.ts` can
check each rule. Three rules err on the safe side:

- A missing number never passes. The sheet says **Not finished** and why.
- A wrong chance or PFD takes no credit.
- A layer takes no credit until every check is ticked: independent, specific,
  dependable, auditable. A safeguard is not a protection layer just because
  someone wrote it down.

Computers make 0.1 x 0.1 x 0.1 come out as 0.0010000000000000002. `tidy` rounds to
12 figures, so a sheet that exactly meets its target is not failed by arithmetic.

## Step 2. What is stored

A sheet is a record of kind `lopa`. Its layers and modifiers are records under it.
Their numbers are in `Record::values` (lesson 12), under names that start `lopa.`.
The table at the top of `lopa.rs` lists them. Undo, instant save and "Save a copy"
work with no new code, because these are records like any other.

The kinds are new, so a study holding a LOPA sheet needs file version 2, which
lesson 12 already set.

## Step 3. Start from a HAZOP cause

`Action::AddLopa { from }` copies what the team already wrote: the cause becomes the
initiating event, the consequence comes over, the worst severity it was rated at
becomes the severity, and its safeguards become layers. A layer whose name matches
a usual one brings its usual PFD. Nothing is ticked.

The sheet remembers the cause (`lopa.from`). If the cause is reworded later, or
gains a safeguard, the sheet says so and offers to list it.

## Step 4. The team's own version

The settings are one record, `setup:lopa`, changed by `Action::Lopa`, one change at
a time (`LopaEdit`). On the **LOPA setup** screen a team can change:

| Setting | Why a team changes it |
|---|---|
| Target frequency per severity | Each company sets its own tolerable risk |
| Usual initiating events, layers and modifiers, with numbers | Company data tables |
| The checks, or whether they are required | Company rules for a protection layer |
| Whether modifiers are used, and what the parts are called | Company wording |
| Extra boxes on every sheet | Owner, due date, references |

The extra boxes reuse the columns of lesson 14. The setup file of lesson 14 carries
all of this to the next study, and a file with a number that makes no sense is
refused whole.

The starting values are examples in common use. **Replace them with your company's
own before relying on a result.**

## Step 5. Test it

```
cargo test -p hazwright-core --test lopa
npm test
npm run tauri build -- --no-bundle
node tests/lopa-app.mjs          # needs tauri-driver, as in lesson 7
```

**You should see** every test pass. The last one starts a sheet from a HAZOP cause,
ticks the checks until the target is met, adds a box, closes the program and finds
it all still there.

**Run it.** `npm start`, then **LOPA** at the top, and choose a cause on the left.

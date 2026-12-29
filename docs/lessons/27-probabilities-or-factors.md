# 27. Probabilities or reduction factors

**Goal.** Let each team choose, before it starts, how LOPA numbers are written, and
get the same verdict whichever it chooses.

| | Probabilities | Reduction factors |
|---|---|---|
| Initiating event | 0.1 per year | once in 10 years |
| Protection layer | PFD 0.01 | RRF 100 |
| The sum | multiplies down | multiplies up |
| Better is | lower | higher |

**Files.** `lopa.rs` in the core; `lopa.ts`, `LopaScreen.tsx`, `LopaSetup.tsx`,
`lookback.ts` and `Sheet.tsx` on screen.

## Step 1. Store one thing, show two

The study holds events per year and probabilities, whichever the team chose. Only
what is typed and shown changes. So the two styles cannot give different answers,
switching loses nothing, and old studies need no conversion.

The choice is one setting, `numbers`, in `setup:lopa`:

```rust
pub enum Numbers {
    #[default]
    Probability,
    Factor,
}
```

`#[default]` is what a study or setup file from before this lesson gets. A setup
file (`.hazsetup`) carries the choice to the next study with everything else.

## Step 2. Two functions, one each way (`lopa.ts`)

`shown` turns what is stored into what a box shows, and `kept` turns what was typed
into what is stored:

| Typed by factor | Stored | Shown |
|---|---|---|
| `100` | `1/100` | `100` |
| (from a usual value) | `0.01` | `100` |

A typed factor is stored as `1/100` and not worked out, so nothing is lost to
rounding. A factor below 1 would be a PFD above 1, so it takes no credit, and the
screen says why in factor words.

## Step 3. The screen

The strip reads **years × factors = 1 in N years**, against the target in the same
form. The layers' box also says what they have to add up to, such as **10,000
needed**. Column titles, usual values, LOPA setup, the Room view and the risk box
all follow the choice.

## Step 4. Test it

```
cargo test -p hazwright-core --test lopa
npm test
npm run tauri build -- --no-bundle
node tests/lopa-app.mjs          # needs tauri-driver, as in lesson 7
```

**You should see** every test pass. One types the same layer both ways and gets the
same verdict.

**Run it.** `npm start`, then **Study setup**, **LOPA**, **How numbers are written**.

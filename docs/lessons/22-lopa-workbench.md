# 22. The LOPA sum, always in view

**Goal.** Everyone in the room sees the sum and the gap to target change as layers
are ticked, however far down the sheet they are.

**Files.** `ui/src/LopaScreen.tsx` and `ui/src/lopa.scss` are largely rewritten.
`lopa.ts` gains the sum term by term. `lopa.test.ts` and `tests/lopa-app.mjs`
changed. Nothing in the study file changed, so old studies open as before.

## Step 1. One place for the arithmetic (`lopa.ts`)

The screen now shows each term of the sum, not only the answer. If the screen worked
those out itself, a box and the answer could one day disagree. So the multiplying
moved out of `assess` into `sumOf`, which returns every term, and `assess` reads its
result from there.

```ts
export function sumOf(input: LopaInput, setup: LopaSetup) {
  // ...a missing or wrong number takes no credit, as before
  return { frequency, modifiers, layers, mitigated, warnings };
}
```

Three small helpers turn numbers into words:

| Helper | Gives |
|---|---|
| `scientific(0.00001)` | `1.00E-05`, every number the same width |
| `times(10000)` | `10,000×` |
| `silFor(100)` | `SIL 1`, the IEC 61511 band for one function |

IEC 61511 starts SIL 1 above a risk reduction of 10, so a gap of exactly 10 reads
**below SIL 1**.

## Step 2. The pinned strip

The header of the sheet holds its number and title, **Go to HAZOP cause**, the
**Sheet** menu, the answer, and the sum:

```
initiating event × modifiers × layers' PFD = mitigated frequency  vs  target
```

It stays put because of two lines of style:

```scss
.lopa-pinned {
  position: sticky;
  top: 0;
}
```

Sticky has one catch. Shift+Tab can move the cursor to a box that is underneath the
strip. `clearOfPinned` notices, and scrolls just far enough to show it.

Colour never carries the meaning alone: the badge says **Target met**,
**Gap: 100× RRF needed (SIL 1)** or **Not finished**.

## Step 3. The layer table

Each check the team set up has its own column, and each layer says **Counted** or
**Excluded**, with the reason. A team with more than five checks gets them stacked in
one column instead. Move and Remove are behind **Actions** on the row, and that menu
opens upwards so the last row's is not cut off.

The table answers to its own width, with a container query:

```scss
.lopa {
  container: lopa / inline-size;
}
@container lopa (max-width: 940px) {
  // the check columns close up
}
@container lopa (max-width: 720px) {
  // each layer becomes a small block, with its checks named
}
```

Without this, a small window squeezed the layer's name to one letter a line.

Adding a layer or a modifier is a plain list. Windows always draws such a list on
screen, which a menu of our own below the last row would not be.

## Step 4. What a team can still change

Everything in **LOPA setup** works as in lesson 15: targets, usual values, checks,
whether modifiers are used, the names of the two parts and your own boxes. The strip
and the table use your names and your checks.

The sheet number (`LOPA-01`) is its place in the list, so it changes if sheets are
moved or deleted.

## Step 5. Test it

```
npm test
npm run tauri build -- --no-bundle
node tests/lopa-app.mjs          # needs tauri-driver, as in lesson 7
```

**You should see** every test pass.

**Run it.** `npm start`, then **LOPA** at the top, and start a sheet from a cause.
Tick a layer's checks and watch the strip.

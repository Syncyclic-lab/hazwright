# 23. The projector view, rebuilt

**Goal.** A Room view the whole table can read in a lit room, that shows the cause being
discussed in the team's own columns, keeps the earlier causes in sight, and can be held
still while the scribe tidies something up.

**Files.** New: `ui/src/projector.ts`, `projector.test.ts`, `projector.scss`. Rewritten:
`Room.tsx`. Changed: `lookback.ts`, `model.ts`, `api.ts`, `App.tsx`, `StatusBar.tsx`,
`style.scss` (the old Room view styles moved out), `web/api.ts`, `tests/app.mjs`.

## Step 1. Send the team's columns, not four fixed ones

The old message had one property for the cause, one for the consequence and so on, so a
column the team added never reached the projector. The message now holds a list:

```ts
export type RoomField = { id: string; name: string; type: ColumnType; lines: string[]; ... };
```

`discussing` in `projector.ts` builds it from `layout`, the same function the worksheet
uses, so names, order and hidden columns always agree with the worksheet. The words for
one column come from `linesFor` in `lookback.ts`, which the history table also uses, so
the top and bottom halves of the screen cannot tell different stories.

## Step 2. Lay it out

`Room.tsx` draws, from the top:

1. A bar with the study, node and deviation, and the three buttons.
2. What the scribe is typing. The top of a window is the last thing to fall off a screen.
3. The cause in large type, its ratings, and a card for each usual column. The team's
   own columns are usually short, so they share one line. Beside them: design intent,
   the node's own boxes and how far the node has got.
4. **Recorded so far** (`Recorded.tsx`, lesson 17): every cause under this deviation, so
   the team can compare. **Hide history** gives the current cause the whole window.

## Step 3. Light first, dark on request

Projectors wash out a dark screen in a lit room, so light is the default. All colours are
`--hw-` variables (lesson 19), so dark is only a second set of values:

```scss
.room[data-theme='dark'] { --hw-surface: #12171f; --hw-ink: #fff; ... }
```

Every text colour differs from its background by at least 7 to 1. The choice is kept in
the browser's `localStorage`: it belongs to the computer and room, not to the study.

## Step 4. Freeze

The window always remembers the newest picture, `live`. Freezing also keeps a copy,
`held`, and while there is one, that is what gets drawn:

```ts
if (event === 'freeze') return screen.held ? { ...screen, held: null } : { ...screen, held: screen.live };
```

Because `live` keeps updating underneath, releasing shows the newest words at once.
`nextScreen` is a plain function, so the test needs no window.

The scribe freezes from their own screen, so the room sees no mouse moving: **Freeze** in
the status bar, `Ctrl+Shift+P`, or Ctrl+K. Two small messages do it (`api.ts`): the
worksheet sends `room-freeze`, and the Room view answers `room-frozen`, which is how the
status bar knows to say **Room view frozen**. `Ctrl+Shift+P` is also the Windows print
shortcut, so the handler calls `preventDefault`.

**Run it.** `npm start`, then **Room view**.

**You should see** a light projector window. Freeze it, type on the worksheet, and the
projector stays as it was until you unfreeze.

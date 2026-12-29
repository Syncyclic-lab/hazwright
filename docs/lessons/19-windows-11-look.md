# 19. The Windows 11 look

**Goal.** Make Hazwright look and behave like a Windows 11 program, without changing what
any screen does. This is the first piece of the redesign: the later pieces rearrange
screens using what is built here.

**Files.** New: `ui/src/theme.scss`, `spacing.scss`, `ui.tsx`, `density.ts`,
`StatusBar.tsx`. Changed: `style.scss`, `lopa.scss`, `App.tsx`, `main.tsx`, `api.ts`,
`src-tauri/src/main.rs`, `tauri.conf.json`. Removed: IBM Carbon (`@carbon/react`).

## Step 1. Name every colour and size once

`theme.scss` starts with a list such as `--hw-shell`, `--hw-ink` and `--hw-accent`. These
are CSS variables. Every other style sheet uses the names, never a colour code, so
changing the look means changing one file.

The window has two layers. The **shell** (command bar, side list, status bar) is tinted.
The **work area** is white and sits on top with one rounded corner, so your eyes go there.

The Room view stays dark for now. It does not repeat any rules: `.room` in `style.scss`
just gives the same variables darker values.

## Step 2. Style the plain controls

Buttons, text boxes and lists are styled by their HTML tag, wrapped in `:where()`:

```scss
:where(button) { border-radius: var(--hw-radius); }
```

`:where()` gives a rule no weight, so any class can override it without tricks.

## Step 3. Replace Carbon with about a hundred lines

We used three things from Carbon: a button, a dialog and a message. `ui.tsx` has all
three. The dialog is the browser's own `<dialog>`, opened with `showModal()`, which keeps
the Tab key inside it and closes on Escape. Its first button is Close, so a stray Enter
changes nothing.

The style sheet of the finished program went from about 213 KB to under 30 KB.

## Step 4. Compact or comfortable rows

`density.ts` sets `data-density` on the page. `theme.scss` gives the row variables other
values for `comfortable`, and every row follows. The choice is kept by this computer
(`localStorage`), not in the study, because it is about your screen and your eyes.
Switch it on the status bar, with Ctrl+Shift+D, or from Ctrl+K.

## Step 5. The status bar

`StatusBar.tsx` only shows what `App.tsx` passes to it: whether the last change is saved,
how far the node has got, how many LOPA sheets meet their target, and whether the Room
view is open. To know when the Room view closes, `main.rs` sends a `room-closed` event.

## Step 6. Mica

Mica is the faint tint of your desktop that Windows 11 shows behind its own programs.

- `tauri.conf.json` makes the window `transparent`, and keeps the normal Windows title
  bar, so the Snap Layouts on the maximise button still work.
- The `backdrop` command in `main.rs` asks Windows for Mica with the `window-vibrancy`
  crate and answers `true` or `false`.
- Only on `true` does `main.tsx` set `data-mica`, which lets the shell show it through.
  On Windows 10 and Linux the shell stays a solid colour.

**Run it.** `npm start`

**You should see** a light command bar with a three-way switch for HAZOP, LOPA and Study
setup, a status bar along the bottom, and tighter rows than before.

# 7. Test the real program

**Goal.** A robot scribe that uses the built program with the keyboard.

**Files.** `tests/app.mjs`.

`tauri-driver` lets Selenium control the window. The test adds a cause, reuses a
safeguard with two letters, undoes, redoes, uses the command box, opens the Room view,
then kills the program while a cell is half typed and checks the text comes back.

It does not click through the Windows file dialogs; it starts the program with a
study file as its argument. It runs on Linux in GitHub's `app-test` job:

```
cargo install tauri-driver --locked
npm run tauri build -- --no-bundle
npm run test:app
```

**You should see** `App test passed`.

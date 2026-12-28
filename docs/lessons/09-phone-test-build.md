# 9. Try it on a phone

**Goal.** A web page that runs the same study engine and the same screens, so the
program can be tried by touch on a phone. It is for testing only. The product is
still the Windows exe.

**Files.** `web/`, `crates/hazwright-core/src/memory.rs`.

## The idea

The Windows program has three layers: the screens (`ui/`), a thin layer of commands
(`src-tauri/`) and the engine (`crates/hazwright-core`). The phone build keeps the
first and last and replaces only the middle one.

| Windows | Phone test build |
|---|---|
| `src-tauri/src/main.rs` | `web/engine/src/lib.rs`, the same commands compiled to WebAssembly |
| `ui/src/api.ts` | `web/api.ts`, which calls that WebAssembly |
| A `.hazw` file | The same SQLite database held in memory, then kept in the browser |
| Keyboard shortcuts | Buttons in `web/Phone.tsx` that press those shortcuts |
| A second window for the Room view | The Room view laid over the worksheet |

## Step by step

1. **Let a study live without a disk.** `memory.rs` adds `Study::in_memory`,
   `to_bytes` and `from_bytes`. It is behind the `memory` feature, so the Windows
   program does not include it. `cargo test -p hazwright-core --features memory`
   proves a study survives the round trip with its undo history.
2. **Wrap the engine.** `web/engine` is its own small workspace. Each function marked
   `#[wasm_bindgen]` can be called from JavaScript and takes and returns the same
   JSON as the Windows commands.
3. **Stand in for `api.ts`.** `web/vite.config.ts` hands the screens `web/api.ts`
   when they ask for `./api`. TypeScript checks that both offer the same functions.
4. **Keep the work.** After every change `web/api.ts` stores the database bytes in
   IndexedDB (`web/storage.ts`).
5. **Make it usable by touch.** `web/Phone.tsx` adds the buttons. They act on
   `mousedown` with `preventDefault`, so the cursor stays in the box being typed in.
   `web/phone.css` turns each table row into a card on a narrow screen.

## Build it

```
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.131 --locked
npm ci
npm run phone:build
```

The version of `wasm-bindgen-cli` must match `wasm-bindgen` in `web/engine/Cargo.lock`.
SQLite is C, so this also needs `clang` (tried on Linux).

**You should see** the files in `web/dist`. Serve that folder with any web server,
for example `npx vite preview web`, and open it in a phone-sized window.

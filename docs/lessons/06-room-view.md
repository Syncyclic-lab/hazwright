# 6. The Room view

**Goal.** A large, dark second window for the projector.

**Files.** `ui/src/Room.tsx`, `ui/src/main.tsx`, the end of `style.scss`.

Both windows load the same page; the address ending `#room` shows the Room view. It
holds no study of its own. The worksheet sends it a small `RoomData` message whenever
something changes, including the text being typed. A newly opened Room view says
`room-ready` to ask for the current state.

`open_room` in `main.rs` moves the window to a second screen if there is one. It is
`async` because creating a window from an ordinary command can freeze on Windows.

The text grows with the window (`clamp`). Whether it reads well at 5 metres has not
been tested yet; try it in your meeting room.

**Run it.** `npm start`, then press **Room view**.

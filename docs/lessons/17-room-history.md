# 17. Look back from the Room view

**Goal.** The team sees the item being discussed and everything recorded before it.

**Files.** `ui/src/Recorded.tsx` (new), `Room.tsx`, `recorded()` in `lookback.ts`, `App.tsx`, `api.ts`, `style.scss`.

**How it works.**

1. The top half stays large: the cause being discussed, its consequence and safeguards.
2. The lower half is a table of every cause under this deviation, with the current one marked.
3. The list beside it holds every deviation with something written. Choose one to look back.
   **Back to what is being discussed** returns to the scribe.

**Why two messages.** The current item is sent on every keystroke, so it must stay small.
The history is larger and is sent only when the study changes.

**You should see** an earlier deviation stay on screen while the scribe keeps typing above it.

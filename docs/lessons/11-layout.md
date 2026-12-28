# 11. One layout from three guides

**Goal.** Keep Carbon's look, and borrow layout rules from Ant Design and Apple.

**Files.** `ui/src/style.scss`, and small changes in `App.tsx`, `Sheet.tsx`, `Room.tsx`.

| Rule | From | Where to see it |
|---|---|---|
| Colours, buttons, dialogs, spacing steps | [Carbon](https://carbondesignsystem.com/) | the `@use` lines |
| 8 px unit, fixed side bar with a flexible work area | [Ant Design](https://ant.design/docs/spec/layout) | `$side-bar`, spacing steps |
| 24-column grid | Ant Design | `<colgroup>` in `Sheet.tsx`, `.heading` |
| Centred page with fixed smallest margins | Ant Design | `--edge` in `.room` |
| Align to one edge; group with space and rules | [Apple](https://developer.apple.com/design/human-interface-guidelines/layout) | `$page-edge`, header `.group` |
| Show less until it is wanted | Apple | the Keys list; "Add safeguard" on the active row |
| Nothing important at the bottom of a window | Apple | the key hints and the scribe's line moved up |

**Why mix them this way.** Carbon stays in charge of how things look, so there is one set
of colours and components. The other two only decide where things go, so the three
never compete. Smaller 2 and 4 px steps are used only inside a control.

**Run it.** `npm start`

**You should see** the same worksheet with straighter edges, more room for safeguards,
a quieter grid, and a **Keys** list at the top instead of a bar at the bottom.

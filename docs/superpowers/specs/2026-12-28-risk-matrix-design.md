# Customizable risk matrix

**Why.** Every company's risk criteria differ, and HAZOP and LOPA both rest on them.
Kyle asked for customizability, with those sections built on top of this one.

**What.** Levels, codes, wording, colours, ranks, the grid, consequence categories and
rating points are all editable, per study, in "Study setup". Causes are rated from the
worksheet. A matrix can be saved to a file and reused.

**Approaches considered for storage.**
1. New tables for the matrix: typed, but each needs its own undo and copy code.
2. One JSON setup record per part, in the existing record table (chosen): undo, patches
   and Save a copy work unchanged, and HAZOP and LOPA add settings the same way.

**Left out.** A password on the lock (the lock only prevents accidents), and target
frequencies, which belong to LOPA.

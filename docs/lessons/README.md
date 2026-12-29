# Lessons

27. [Probabilities or reduction factors](27-probabilities-or-factors.md)
28. [Standard templates, and a choice before every study](28-standard-templates.md)
To put your folder in the state at the end of lesson 3:

```
git log --all --oneline --grep "^Lesson 3:"    # prints the commit's short id
git show <id>                                  # what the lesson added
git checkout <id>                              # your folder as it was then
```

Lessons 1 to 3 need Rust only. Run `git switch main` to come back.

1. [Set up, and describe a study](01-setup-and-model.md)
2. [Save every change at once, and undo it](02-study-file-and-undo.md)
3. [What a person can do, and proof that it works](03-actions-and-tests.md)
4. [Screen logic you can test](04-screen-logic.md)
5. [The Scribe sheet in a desktop window](05-scribe-sheet.md)
6. [The Room view](06-room-view.md)
7. [Test the real program](07-app-test.md)
8. [Build the Windows exe](08-windows-exe.md)
9. [Try it on a phone](09-phone-test-build.md)
10. [Try to break it, then fix what broke](10-stress-fixes.md)
11. [One layout from three guides](11-layout.md)
12. [Room for a team's own choices](12-values-and-settings.md)
13. [Your own risk matrix](13-risk-matrix-screen.md)
14. [Let each team build its own HAZOP](14-your-own-hazop.md)
15. [LOPA that each team shapes for itself](15-your-own-lopa.md)
16. [Close the last gaps](16-last-gaps.md)
17. [Look back from the Room view](17-room-history.md)
18. [Put the sections together](18-putting-it-together.md)
19. [The Windows 11 look](19-windows-11-look.md)
20. [Pick severity and frequency, read the risk](20-severity-and-frequency.md)
21. [One tree to move around, and a header that stays](21-study-tree.md)
22. [The LOPA sum, always in view](22-lopa-workbench.md)
23. [The projector view, rebuilt](23-projector-view.md)
24. [A start screen that gets you into the meeting](24-start-screen.md)
25. [Setup cards and a sorted command box](25-setup-cards-and-command-box.md)
26. [Rows that give the words more room](26-hazop-rows.md)
<<<<<<< HEAD
28. [Standard templates, and a choice before every study](28-standard-templates.md)
=======
27. [Probabilities or reduction factors](27-probabilities-or-factors.md)
>>>>>>> origin/claude/project-thread-q5mc77

## Tools to install first (Windows 10 or 11)

1. Git.
2. Visual Studio Build Tools, with "Desktop development with C++". Rust uses its linker.
3. Rust, from rustup.rs. Check with `cargo --version`.
4. Node 22. Check with `node --version`.
5. WebView2 is already part of Windows 11.

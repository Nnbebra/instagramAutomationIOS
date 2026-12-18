# Local iPhone: account identity and action checks, 27 November 2026

Scope: the isolated `codex/iphone-11-local` checkout and the connected iPhone. The server and the other agent's checkout were not modified.

- Local account verification uses the exact username on a proven own-profile screen, or the uniquely selected account in the account switcher. A display name alone is not proof. If a scrolled profile hides the username after switching, the code reopens the profile and checks the selected switcher row. The drawer must close before continuing.
- Live switching selected `wexbloood322`, `wexbloodsoftware` and `wexblood3`; the first two were verified on the profile, and the third by its selected switcher row when the profile was scrolled. The already-active, scrolled third account and initial active-account detection were also checked. An initial test assertion that required the username to remain visible failed for that scrolled state; the selected row supplied the exact identity instead.
- On a verified own video, the like verifier recognized the actual WDA attribute ordering. The original unliked state was restored. The saved-collection sheet was recognized and dismissed in a live check; the original unsaved state was restored.
- Targeted automated checks: 95 Vitest tests across ten suites, three USB bridge Python tests, TypeScript typecheck, and the Electron source build passed. These cover parts of switching, media handling and Reels; they do not establish complete feature parity. The full test suite was stopped when server-oriented tests launched external device tooling. Publication, messages and all combinations of warmup actions were not verified in this run.

Existing reports describe previous USB transfer, Reels/comment and longer warmup tests. Re-run live tests when the Instagram UI or device setup changes.

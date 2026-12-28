# Skydocked desktop comparison · Linux · 2026-12-27

**Partial coverage.** [Recon](recon.md) records 15 surfaces and six workflows. [The matrix](features.csv) compares 34 capabilities at the granularity named in each row. “Yes” means Skydocked supports that action. It does not establish identical service coverage, timing, defaults, keyboard layouts or every failure state. Some reference behaviors were only listed in help or the [desktop guide](https://docs.grok.com/grok-bot/chat-and-collaboration). No reference messages were sent.

## User-visible results

|Workflow|What changed and what was exercised|Evidence|
|---|---|---|
|Find a previous Bot|Back and forward follow visited Bots. Holding Control and tapping Tab previews the proposed switch. Control release commits and Escape cancels. Branching, deletion, redraws and restart boundaries have tests.|[Native desktop](evidence/desktop.mp4), [browser tests](../e2e/desktop-shortcuts.spec.ts), [history tests](../app/test/visits.test.mjs)|
|Reuse a message|Ctrl+L adds selected transcript text to an existing draft or focuses the input. Ctrl+Enter can submit from the sidebar or header. Search inputs, open menus and dialogs are guarded. Native interview submission advanced once. A room post with no provider showed a visible failure and the room retained the messages on restart.|[Room without provider](evidence/no-provider.mp4), [successful test-provider path](../scripts/verify/rooms-flow.mjs)|
|Set up a room|Ctrl+Shift+N reports an unavailable service or insufficient Bots. The filter preserves the lead and hidden picks when the query changes. Creating a room, changing membership order, saving and restarting retained the new lead. The local daemon returned the expected ordered IDs.|[Before](evidence/room-before.png), [after](evidence/room-after.png), [create](evidence/search.mp4), [edit](evidence/edit.mp4), [reopened](evidence/lead-after-restart.png)|
|Adjust the workspace|Both docked edges accept dragging, arrows, Home, End and double-click. Native restart restored 340px and 355px. At 1100px, the browser test retained at least 480px for chat. At 390px there were no docked separators or horizontal overflow in help.|[Resize and zoom](evidence/desktop.mp4), [after restart](evidence/restart.mp4)|
|Use settings and commands|The saved spelling preference reaches both composer types. Tested the Bot textarea property on reload. Ctrl+Alt+U and Ctrl+Shift+U toggle the same read state. Ctrl+Shift+W and M open Connect apps, matching observed behavior despite the reference help label. Escape clears search then closes, including on WebKitGTK.|[Catalog after restart](evidence/restart.mp4), [browser tests](../e2e/desktop-shortcuts.spec.ts)|
|Control the desktop window|Native zoom enlarged the 280px rail to 308 physical pixels and reset to 280. F11 set and cleared the X11 fullscreen state under Openbox. Browser chrome remains browser controlled.|[Native steps](test-plan.md), [help before](evidence/before.png), [help after](evidence/after.png)|

The help images, desktop clip and [early room demo](evidence/room.mp4) used main at 594a9494, before and during implementation. The updated upstream catalog landed before the restart clip. The room comparison uses the same test fixture with and without Bot search on 186c4b71. The create and edit clips show the final native picker. All recordings use a disposable Skydocked profile. Reference captures stay local.

## Measurements and choices

- **Selection timing.** A Chromium range contained 96 characters before textarea focus and zero afterwards. Read it first and append a newline when the draft needs one. The exact reference delimiter is unknown. Keep selection local to the transcript.
- **State.** The native restart and browser reload checks support using the existing preference and room stores. Keep at most 100 visits per window, commit pane widths on release and clamp them at display time. Only the final Ctrl+Tab choice opens a chat. These are Skydocked implementation choices.
- **Resize during animation.** The first hosted run measured 477.59px of chat at a 1100px window width. All six local repeats went below 480px. A JavaScript cap passed the original test but a ResizeObserver still measured 150px on the first frame when shrinking from 1440px with both panes maximized. A percentage-based CSS cap preserved the 480px minimum. Both resize cases passed ten consecutive runs each with retries disabled.
- **Layout.** Replica's edge comparison of the keyboard dialog with a 16px inset scored 54.3 before and 57.7 after. The reference crop was 868×520, Skydocked 868×528 then 868×608. The extra height accommodates Skydocked's own commands. Keep the additional rows and responsive layout. Visual similarity alone gives no credit for a working command.
- **Scope.** The sampled matrix goes from 7 supported, 11 partial and 14 absent to 19 supported, 9 partial and 4 absent. Two service-specific rows remain unscored. Replica's provisional weighting gives 40.6 then 75.4 out of 100 for those 32 rows, with 5 of 7 high-priority rows supported. These weights are for triage only. The sample concentrates on desktop commands and cannot estimate overall product parity.

## What remains

- **Observed controls without a verified equivalent** include Page comments, task teaching, hold-to-talk and hardware acceleration. Skydocked retains toggle dictation. No placeholder commands or inert settings were added.
- **Partial workflows** include account handoff, permission policies, provider-dependent voice, Bot knowledge, Library filters, catalog coverage, timezone/import and Vault. Skydocked rooms use local Bots. External recipients and collaborative editing were not tested. Decide the sharing, consent and device-control model before extending those workflows.
- **Unverified** includes hosted plans and referrals, passkey enrollment, external OAuth completion, live model delivery, microphone use, OS spelling dictionaries, hardware and device changes, other platforms, all remote account variants and exhaustive loading/error paths. Reference actions that would change account state or expose private records were left untested.
- **Shortcut limits.** Browser-reserved combinations may stay with the browser. Native verification used Linux X11. Ctrl+Enter outside the composer is documented in the guide and was tested in Skydocked. No message was submitted in the reference to confirm it there.

See [test steps](test-plan.md), [implementation log](build-log.md) and [reproduced failures](bugs.md).

## Local verification

The implementation is in 7cc2d72a. The [live summary](evidence/live.json) preserves the base SHA and dirty flag recorded just before the code commit. It includes step counts and all 14 room checks. The automated daemon flows use test providers. Only the native runs test the desktop window manager and WebKitGTK.

|Check|Result|
|---|---|
|Root typecheck and build, app TypeScript and Vite build, ESLint and Knip|Passed with Node 24.24.0|
|Root tests, clean four-worker rerun|2,058 passed and 21 skipped. All seven shell completion tests then passed with a local Fish binary. The 20 real Docker box tests require the dedicated image and host job in CI.|
|Lint rule tests|475 passed|
|App unit tests|615 passed|
|App interaction, saving, Vault, Home and decisions|75, 319, 5, 16 and 2 passed respectively|
|Playwright Chromium|98 passed, including eight new scenarios. The room filter was added afterwards and covered in the live flow and native runs.|
|Live verification|24 of 24 flows passed, 237 steps|
|Tailnet|Go vet and tests passed|
|Report worker|Typecheck, 138 tests and dry-run build passed|
|Tauri|Locked debug build and 19 tests across capabilities, commands and reports passed|
|Packaging|Four Debian package fixture checks passed after extracting a checksum-verified dpkg locally. No system install. ShellCheck passed for the box scripts.|

A first live run was interrupted. An overlapping rebuild left seven Chromium interaction checks without the Skydocked global. All 75 passed on rerun. Six root suites reported failures under load, including timeouts and a daemon startup failure during the rebuild. The six files passed all 326 tests on a two-worker rerun. No test timeouts or assertions were relaxed to recover. The [layout and goals corrections](bugs.md) address independent baseline issues. Hosted CI and review status belong to the pull request.

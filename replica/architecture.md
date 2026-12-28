# Implementation plan

1. S03–05 use Skydocked's existing keyboard dispatcher and Bot selection action so a visit still opens the conversation and marks it read. Keep bounded history per window, discard forward history on a new branch, skip deleted targets and clear on reset. Defer Ctrl+Tab activation until release. Never write a preview selection to the daemon.
2. S03, S06, S09 and S11 use the existing composer, room creation and catalog. Keep browser, Home and local storage paths. Read the selection before moving focus. In a Chromium prototype a 96-character selection became zero characters after focusing the composer. Reading first retained all 96. Use the current draft, never clipboard contents.
3. S03 and S07 resize only docked panes. Constrain both together, keep the original defaults and store optional dimensions in the existing preferences document. Commit on pointer release to avoid saving on every frame.
4. S04 use built-in Tauri window and webview operations scoped to the main window. Keep browser window controls browser-owned.

No server schema, routes, provider grants, billing integration or reference service dependencies needed. Risks include stale IDs, IME or modal key interception, saving partial drags and changing chat while a draft is in flight.

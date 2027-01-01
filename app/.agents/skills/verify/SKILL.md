---
name: verify
description: Verify Skydocked's React chat UI in Chromium with Playwright when changing chat, approvals, permissions, search, exports, usage or Marketplace. Capture traces against the offline demo.
---

# Verify Skydocked

Run commands at the repository root. Read [the map](features/README.md) before choosing a journey.

## Launch

Use Node 24 on Linux. Run `nvm use` if you use nvm. In a fresh checkout install the two packages once.

```sh
npm --prefix app ci
npm --prefix e2e ci
e2e/node_modules/.bin/playwright install chromium --only-shell
npm --prefix app run build
```

Each run starts its own Vite server with
`npm --prefix app run dev -- --host 127.0.0.1 --port 4173 --strictPort`.
Playwright opens a fresh Chromium context per test. The demo query seeds the chats.
It needs no daemon, login, database migration or provider key. Doctor checks
the sidebar and composer. A listening port alone does not establish readiness.

## Doctor

Run `app/.agents/skills/verify/run doctor` first and repeat it if the UI looks wrong.
This read-only smoke test requires the Skydocked title, eight Bots, Marlow's composer,
the model picker and the simulated conversation notice. Require one pass and exit 0.
The helper ignores inherited base URLs and disables server reuse. If port 4173 is
taken set another, e.g. `export SKYDOCKED_E2E_PORT=4189`. Leave occupied ports alone.

Run one helper at a time in a checkout. Vite allows one dev server per checkout, on
any port, so your own `npm --prefix app run dev` also blocks the helper. It then fails
with `Found another Vite dev process for this project`. Use another worktree with its
own `npm ci` and port for concurrent runs.

## Drive

Run the command in each relevant map entry. For a surface without an entry, pass the
name of its spec, e.g. `run routines` for `e2e/routines.spec.ts`. The helper uses the
repo's Playwright tests with one worker and no retries. Each invocation repeats launch
and teardown.
For a missing path, extend the matching spec using `openApp(page)` in
`e2e/helpers.ts` and the controls in the map. Keep each journey in a fresh test.
Use the UI for changes. Never call internal setters or test endpoints.

## Evidence

The helper prints a unique directory under `artifacts/skydocked/`. Keep its
`run.log` and each `results/*/trace.zip`. Report the revision, test, entry point,
exit code and artifact paths. Inspect the action, DOM snapshots and resulting
frames with `e2e/node_modules/.bin/playwright show-trace` followed by the trace path.
Check the download body or reload result for mutations. Inspect the Network tab
for unexpected requests before claiming an action stayed local.

Use Skydocked's built-in simulated provider only. Browser proof covers the React UI.
Native Tauri windows, agentd, agentctl, SQLite persistence, live providers and
external tool effects need separate checks on a disposable desktop profile.

## Cleanup

Playwright closes its contexts, deletes temporary downloads and stops its own
Vite process on exit, including test failures. After an interruption check
`ss -ltnp "sport = :${SKYDOCKED_E2E_PORT:-4173}"`. Stop only a leftover PID you can
identify as this run's child. Never kill by name. Keep the proof directory.
Check that the log and trace files still exist after teardown with
`find artifacts/skydocked -type f -name run.log -o -name trace.zip`.

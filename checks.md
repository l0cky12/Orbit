# Checks for feat/teammates-rooms-subagents

Node 24.24.0 and Rust 1.98.1 on Linux. Everything ran at b7ceb2c. After e8ded53, which only deletes three comments, lint, the type checks, `test/rooms.test.ts` and the phone unit tests ran again.

| Check | Result |
|---|---|
| `npm test` | 1,251 passed, 2 skipped |
| `npm run typecheck`, eslint, knip, `npm run lint:rules` | pass |
| App unit tests | 428 passed |
| `interact.mjs`, `saving.mjs` | 73 of 73, 280 of 280 |
| Playwright (`e2e`) | 45 passed |
| `npm run verify:live` | 12 of 12 flows |
| Phone: typecheck, unit, live, iOS export | pass, 341 unit and 15 live |
| `cargo fmt`, clippy, `cargo test` | pass, 195 tests |

`test/multi-agent-crash.test.ts` kills agentd with SIGKILL before and after each of the 21 event writes of one scenario, 42 runs. Each run must deliver every message and every worker result once. With the dedupe key broken on purpose, 3 of the runs failed.

`exchange.txt` is a run of the built agentd with the fake model: two Bots write to each other, and a worker wakes its Bot after a SIGKILL.

`desktop/` has screenshots of the real page against a real agentd, from `npm run verify:live -- rooms`.
`iphone-web-render/` is NOT an iPhone. It is the phone code drawn by react-native-web in Chromium with made-up data, so glass, symbols and fonts differ. The iOS workflow of the PR takes the simulator screenshots.

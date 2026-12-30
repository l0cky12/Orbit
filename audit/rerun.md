# Earlier follow-up execution record

The table records the run before the [six additional counterexamples](six.md) and [final 22 rechecks](final-pass.md). See those reports for later counts and the expanded audit Vitest suite. The voice program also checks restoration after a fifth process exit.

30 December 2026, baseline 8bbc1424. Use the root environment in [README](README.md), including npm ci at the root, the Windows storage helper, Go and Python with audit/requirements.txt. The follow-up also needs Git for Windows Bash, Linux x64 with npm, Python and Bash (tested in Ubuntu WSL), and network access to install locked dependencies and the temporary Node toolchain. Use a clean checkout for npm ci. Test traffic uses isolated homes, fake providers and loopback. No login, container, cloud provisioning, preview build, physical phone or installation is needed.

All paths below start at the repository root. On this host the default npm shim used Node 26 for some installs, with an engine warning. Executable tests and bundle checks used Node 24.24.0. Prefer Node 24 throughout. Vitest builds the root daemon in its normal setup. The Linux script uses a fresh temporary directory with Linux dependencies, Node 24.24.0 and npm 11, and copies compiled dist from the checkout. This sidesteps loading a Windows SQLite DLL on Linux. If Git changes shell script line endings, keep audit/linux.sh in LF format.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true # PowerShell 7.3+
$env:Path = "C:\Program Files\Git\bin;$env:Path"
$py = "audit/.venv/Scripts/python.exe"
npm ci --prefix app --ignore-scripts --no-audit --no-fund
npm ci --prefix apps/mobile --ignore-scripts --no-audit --no-fund
npm ci --prefix packages/cloud-control-plane --ignore-scripts --no-audit --no-fund
npm run build
& $py audit/protocols.py
node --import tsx audit/restore.mjs
node --import tsx audit/delivery.mjs
node --import tsx audit/cloud.mjs
node --import tsx audit/call-cut.mjs
node --import tsx audit/replay.mjs
node --test audit/uploads.test.mjs
node audit/bundle.mjs
wsl.exe -d Ubuntu --cd "$PWD" --exec python3 -B audit/wire.py
wsl.exe -d Ubuntu --cd "$PWD" --exec bash audit/linux.sh
node node_modules/vitest/vitest.mjs run --config audit/vitest.config.mts --reporter=verbose
node node_modules/vitest/vitest.mjs run test/concurrent-chat.test.ts test/crash-recovery.test.ts test/home-continuity.test.ts test/home-move-retired.test.ts test/moved-bots.test.ts test/chat-follow-ups.test.ts test/voice-calls.test.ts test/event-log.test.ts test/db.test.ts test/slack-queue.test.ts test/voice-turn-retries.test.ts --maxWorkers=3 --reporter=verbose
node node_modules/vitest/vitest.mjs run test/step-reader.test.ts test/draft-send.test.ts test/cli-backup.test.ts test/stop-control.test.ts --maxWorkers=3 --reporter=verbose
node --test app/test/native.test.mjs app/test/attachment-upload.test.mjs
Push-Location apps/mobile
try { node node_modules/vitest/vitest.mjs run --project unit test/chat.test.ts test/sse.test.ts --reporter=verbose } finally { Pop-Location }
Push-Location packages/cloud-control-plane
try { node node_modules/vitest/vitest.mjs run test/quota.test.ts test/service.test.ts --reporter=verbose } finally { Pop-Location }
& $py audit/validate.py
```

For a fresh site index run the inventory and matrix steps in README.md. The matrix requires the locally generated sites.tsv. Validation without --matrix checks the previously recorded ledger against the checkout and the evidence index against the registry. It does not execute the proofs. A nonzero exit, missing tool, unexpected timeout or drift requires investigation.

## Observed results

| Check | Result |
|---|---|
| audit Vitest config | 3 files, 10 passed, including single, overlap, no-contention control, delayed retirement with two client lifetimes, ordinary shutdown and four original checks |
| Eleven root suites | 207 passed, 1 Windows platform skip in home-continuity concerning Meet controls during a Home move. The Linux shutdown witness tests a different behavior. |
| Four additional root suites | 105 passed after selecting Git Bash. Windows System32 bash initially returned no CLI completion flags for the Windows path, giving 104 passed and 1 failed. |
| Desktop native and attachment suites | 76 passed |
| New native attachment schedules | 4 passed, including the assertion that the bad interleaving reproduces |
| Mobile unit chat and SSE | 31 passed after installing the mobile lockfile dependencies |
| Cloud quotas and service | 40 passed |
| Protocols | Home 6 states / 21 edges, report 11 / 36, four Z3 checks with satisfiable premises and unsatisfiable negations |
| Direct checks | All expected observations in [followup.tsv](followup.tsv) were reproduced, including four real process exits during voice reporting and one during restore. |
| Ledger | 2,096 baseline paths and 69 properties. 22 PROVEN, 19 DISPROVEN, 5 BOUNDED, 23 TESTED, 0 UNKNOWN. |

These counts overlap earlier runs. A passing witness checks the observed failure, not a corrected contract. For example a fixed implementation that reschedules on busy will make the stranded-task assertion fail. Once a correction lands, replace those observations with intended outcomes and retain the controls. The original witnesses.mjs --regression switch covers the original nine only.

**Harness checks.** A partial HTTP body alone was insufficient evidence of a failed desktop request. The retained H12 witness writes the full request, closes one client and waits for its close event before the other connection restores. Merely pausing a Node socket did not reliably delay parser consumption. The test selects stream mode before pausing and explicitly checks that no retirement has committed before rollback. For H10 the final Linux test uses an actual SQL failure in Meetings.close. A preliminary injected callback failure was discarded. The Linux child explicitly exits after checking the retained lock because the rejected stop leaves live handles. The parent checks the lock again after exit. A Windows bundle cleanup failure during harness development was resolved by loading the mapped native library in a short-lived child.

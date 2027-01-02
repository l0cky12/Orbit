# Skydocked correctness audit

Baseline `8bbc1424c624e21603fda7f020e8ea1121a8769c` on Windows x64, 30 December 2026. The working tree was clean before the audit. Changes are confined to audit artifacts. No deployment, production configuration change, installed-app change or production fix was made.

**Partial repository-wide audit.** All 2,096 tracked baseline paths are inventoried. There is no completeness argument for all implicit invariants, reachable mutations or environment interactions. A file appearing in the ledger carries no guarantee by itself. Of 69 explicit properties, 37 have scoped proofs and 32 have counterexamples. No rows remain TESTED, BOUNDED or UNKNOWN under the stated interpretations.

**Final pass.** The [22 rechecks](final-pass.md) yielded 15 source proofs and seven counterexamples. See the [per-ID evidence](final-pass.tsv) and [reproduction steps](final-pass.md#reproduce-the-final-pass). F3 counts a review as invalidated only if it stays invalid after an edit reversal. V4 allows differing client and daemon Unicode versions. G1 includes the fixture's own timeout and teardown. These distinctions affect the results.

**Follow-up on H1–H18.** The [last six counterexamples and reproduction commands](six.md) bring this group to 16 DISPROVEN and 2 PROVEN. See the [earlier ten failures](followup.md), [two conditional proofs](refinement.md), [observations by ID](followup.tsv) and [earlier run](rerun.md). Prioritize recovery after restore, reconciliation of remote effects, progress after a failed commit and queue rollback ordering. Production behavior is unchanged.

## Read the evidence

* [Original findings](findings.md) covers the first nine contracts across six groups. The two attachment stores replace earlier data on repeated IDs. A voice request can be omitted and scheduled notifications can suppress meaningful text. Weekly reminders can drift after DST. Other findings cover interval preview, byte accounting and Unicode cuts.
* [Registry, assumptions and open obligations](registry.md) is the formal property specification. [Proofs and transitions](proofs.md) maps projections and preservation arguments to source and compares SMT with explicit search. Only the isolated mathematical lemmas are machine-checked. Read the source arguments before carrying a proof to a different revision.
* [Observed SQLite catalog](schema.json) records 118 named schema objects and 11 foreign-key column pairs in the main database of a fresh test daemon. [Schema test](schema.test.ts) rewrites this file on each audit integration run using DDL only. It checks seven child relations referencing routines. Attached databases, optional features and upgrade histories can have different schemas.
* [Property matrix](matrix.tsv) is a sortable view. [File inventory](coverage.tsv) includes scan type, parser errors, candidate topics and normalized digest. Join file topics on ID. [Recorded run](results.txt) contains observed counts, solver decisions, timing medians, failing contracts and test summaries. Full site and dependency tables are generated locally to avoid checking in copies of source excerpts.
* [Reproducers](witnesses.mjs), [daemon integration tests](voice.test.ts), [implementation checks](checks.mjs), [solver and state explorer](proofs.py) and [Rust extraction](native.py) are independently rerunnable. The controls in the integration test distinguish an actual dropped request from a failed harness.

## Reproduce on Windows

The inventory describes a specific revision. Validation intentionally fails if other tracked paths or their contents have changed. To reproduce the recorded results from a newer branch containing this audit, use a full clone with the historical commits. From its root, prepare a separate directory in PowerShell 7.3 or later. This leaves your existing checkout untouched.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$auditCommit = git rev-parse HEAD
$replay = Join-Path $env:TEMP ("orbit-audit-" + [guid]::NewGuid())
git clone --no-checkout --no-hardlinks . $replay
Set-Location -LiteralPath $replay
git switch --detach 8bbc1424c624e21603fda7f020e8ea1121a8769c
git restore --source=$auditCommit --worktree -- audit
```

Run the commands below in that directory. The original nine counterexamples, the [H-series](rerun.md), the [six follow-up cases](six.md) and the [final pass](final-pass.md) have separate programs. Normal repository CI does not run the full audit.

From the repository root use Node 24.24.0, npm 11, Python 3.12, Go 1.27.4 and a Rust 2024-capable toolchain with a working linker. This machine's default Node was 26, so the recorded run used a temporary Node 24 binary and Go distribution. The MSVC linker was absent. The successful native run used the standalone Rust 1.101.0 GNU toolchain in a temporary rustup home. No system defaults need to change. Confirm that npm uses Node 24 as well. Use a clean checkout for npm ci, which replaces dependencies. Python assertions must be enabled.

```powershell
node --version
npm --version
go version
rustc --version
npm ci --no-audit --no-fund
npm ci --prefix audit --ignore-scripts --no-audit --no-fund
npm ci --prefix app --ignore-scripts --no-audit --no-fund
npm ci --prefix apps/mobile --ignore-scripts --no-audit --no-fund
npm ci --prefix packages/cloud-control-plane --ignore-scripts --no-audit --no-fund
node scripts/build-go.mjs storage
python -m venv audit/.venv
$py = "audit/.venv/Scripts/python.exe"
& $py -m pip install -r audit/requirements.txt
& $py audit/validate.py
& $py audit/proofs.py
& $py audit/native.py
node --import tsx audit/checks.mjs
node --import tsx audit/witnesses.mjs
node node_modules/vitest/vitest.mjs run --config audit/vitest.config.mts --reporter=verbose
node node_modules/vitest/vitest.mjs run test/multi-agent-crash.test.ts test/reminders.test.ts test/event-log.test.ts test/db.test.ts test/chat-follow-ups.test.ts test/cron.test.ts test/notifications.test.ts test/voice-calls.test.ts app/test/usage.test.ts --maxWorkers=3 --reporter=dot
Push-Location sidecar/tailnet
try { go test -count=1 ./... } finally { Pop-Location }
```

All of the above verification checks should succeed for the baseline. The repo Vitest global setup builds the daemon and creates an isolated Windows profile. Its fixtures include deliberate process kills of test daemons, temporary databases, synthetic providers and local HTTP endpoints. The Go suite uses its test network. The audit never launched an Arch preview. The root lock supplies tsx, Croner, semver, better-sqlite3 and the libraries needed by imported functions. The audit lock adds only fake-indexeddb. No separate phone or desktop install is required to exercise the imported pure functions.

Run the corrective regression assertions separately. An exit of 1 naming all nine IDs is the recorded result. A different exception is a harness failure. This mode checks current output against intended contracts, while default mode checks that the failures still reproduce. The test for R4 assumes a wall-clock recurrence. If product semantics change, revise that expectation explicitly.

```powershell
node --import tsx audit/witnesses.mjs --regression
```

For later revisions validate the existing ledger first. Then regenerate on purpose and inspect the diff. The scanner reads the tracked working files listed by Git, excluding audit itself. Untracked production files need separate review. The validator checks IDs, paths, digests, status shape, matrix membership and regression evidence. It does not re-prove a changed function. Update the narrative and results after rerunning checks. Do not mechanically carry classifications forward.

```powershell
& $py audit/inventory.py
& $py audit/validate.py --matrix
Import-Csv audit/generated/site-matrix.tsv -Delimiter "`t" | Where-Object path -eq 'src/task-capacity.ts'
Import-Csv audit/generated/dependencies.tsv -Delimiter "`t" | Where-Object path -eq 'src/engine.ts'
```

## Discovery passes and limits

**Pass one.** Start from daemon setup and release, event persistence and fold, queue dispatch, timed and event routines, mobile editor and browser/daemon attachment storage. Follow actual reads and writes across service boundaries. Use declarations, comments and fixtures only to propose contracts. The inventory parses 1,596 TS, TSX, JS, Rust, Go and Python files using tree-sitter. It records declarations, assignments, calls, scheduling points and SQL-like text, including nonmutating candidates. It records nonblank lines for 88 other scripts and configuration inputs, including Swift, packaging and workflows. The other 412 entries are data, assets, manifests, lockfiles or documentation with no inferred transition coverage. They can still affect behavior.

The five parser-error nodes in src-tauri/src/voice/microphones.rs and one each in test/client-auth.test.ts, test/diagram-threads.test.ts, test/sandbox.test.ts and test/windows-files.test.ts trigger additional line-level coverage. Error recovery is not proof those ASTs are accurate. Across all groups the candidate counts are 49,168 writes/declarations, 166,511 calls, 61,435 suspension or scheduling nodes and 733 SQL matches. Counts overlap. In the 1,149 parsed or line-scanned files outside the historical and fixture groups these counts are 26,540, 71,395, 21,804 and 513. The group is path-based, not a shipping manifest.

**Pass two.** Comparing the two attachment stores extended A1 to A2 on Windows storage. Repeating a reminder twice across the gap exposed R4 despite single-week and linked-task tests. Following voice clipping through the next model request established V1 and V2 over HTTP. Comparing both stream consumers yielded S1 and S2. Checking Meet's upstream answer truncation added M2. The pass also identified obligations H12–H18 across restart, storage, workers, client state and speech.

**Blind spots.** Site detection is syntactic. It does not resolve aliases, macros, reflection, SQL interpolation, embedded scripts, generated code, IPC dispatch, ORM effects, external state, every callback or nondeterministic interleaving. A SQL keyword match can be prose. An import or table mention is a dependency candidate, not a call graph. All candidate invocations are retained even when side effects are unknown. The 474 fixture-group and 239 historical-group paths are catalogued, not treated as runtime guarantees. Historical prototypes, visual replicas and benchmark inputs were excluded from semantic proof absent established production entry points. The full app, installers, iOS, external providers, hosted workers, physical audio, compositor and cloud services were not run. No live account data or remote actions were needed. No offensive security or cryptanalytic assessment was performed.

**Decisions.** Decide how to handle nonexistent wall-clock times and how permissive the silence sentinel should be. For the follow-up, spell out delivery expectations during source churn, recovery guarantees after storage failure and the provider ordering contract. The reports separate observed behavior from proposed changes.

**Since this audit.** Bots no longer join Google Meet calls. M1 and M2 were about the code for that and have no witness any more. M3 is now a limit of `Transcript` in `src/meet/transcript.ts`, and `checks.mjs` checks it there. H10 no longer happens with a recording: `shutdown.mjs` shows that the daemon stops and releases its lock when the words of a call cannot be saved.

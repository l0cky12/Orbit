# Counterexamples for the last six follow-up obligations

Baseline `8bbc1424c624e21603fda7f020e8ea1121a8769c`, 30 December 2026. All six original predicates in the [registry](registry.md) are **DISPROVEN**. These results complete H1–H18. The 17 TESTED and 5 BOUNDED rows at the time of this run were subsequently [rechecked](final-pass.md). This is a classification of the registered propositions, with no claim of exhaustive discovery.

## Impact and scope

| Priority | ID | Observable failure | Contract decision |
|---|---|---|---|
| High | H4 | Move retry succeeds with zero active copies | Must a retry check current ownership after a restore? |
| High | H5 | An identical external key creates two records. An old draft can send twice. | How long must the service reconcile an uncertain operation? |
| High | H7 | A connected client combines a superseded chat with the current one | Must open clients detect a history change under the same session ID? |
| Medium | H6 | A report stays at writing without speech or a job to write it | What terminal state should represent intentionally omitted speech? |
| Medium | H13 | A rejected update becomes enabled on upgrade | How should equal timestamps with conflicting decisions be resolved? |
| Medium | H11 | The Debian box advertises a connector without its executable | Should this feature ship on boxes or be hidden there? |

Priority reflects potential consequence and recovery effort. Incidence is unmeasured. For H5 the billing witness creates **customer records only**. No payment, invoice, live provider, user account or external message was involved.

**Assumptions.** Use J, D, T, I and P from the registry, with these concrete choices. A successful supported restore replaces the active database. H4 and H7 retain service and logical object identity across the restore. The auxiliary H5 draft test retains the identity of the caller's request. H6 instead uses disaster recovery to a fresh home with only the archive available. Backup exclusions are intentional. No premise requires recovering an excluded secret or utterance if a failure is surfaced. H5 permits finite provider receipt retention. H11 includes the supported CI box target and runtime features its daemon declares. H13 counts effective skill settings as logical data. Equal wall-clock samples are allowed. These choices matter. Restricting a contract to uninterrupted histories, perpetual receipts, desktop installers or raw rows would change the proposition.

For safety, one reachable state with a false consequent refutes G. For progress, the H7 execution is extended with a fair, stable connection on a fixed history. H6 also admits a quiescent continuation. The source arguments justify the infinite suffixes. The finite runs alone cannot do so.

## H4

**Witness** [continuity.test.ts](continuity.test.ts), H4. One empty Home, one source, one bot with one chat. Count active placements of that bot and its assigned chat, excluding offline safety copies. Let `(f,d)` denote source frozen and destination placement present. The required count on completion is `1−f+d=1`.

1. Back up the empty signed-in destination. Move once. The state goes from `(0,0)` to `(1,1)`. The destination can read the chat and the source rejects a write with 409.
2. Stop the destination, restore its pre-move archive, and restart with the same Home port and account. Restoring removes the destination placement, giving `(1,0)`. The source is untouched.
3. Sign in again and retry the identical bot mapping. Account identity is checked. The operation returns `{ok:true}`. The source still returns 409, the destination returns 404 for the chat and its bot list is empty. The count is zero.

**First failure.** The restore breaks the persistent ownership relation. For the event predicate, the first false completion is the retry. `src/home/move.ts:35–52,131–158,172–186` freezes writes and clears the payload on success. At `102–121` the null payload short-circuits after account verification. Lines 91–94 return success without checking the destination receipt. `src/cli-backup.ts:261–275,281–309` swaps only the restored home's active data. Safety copies may permit manual recovery. Permanent data destruction was not established.

**Correction.** Persist a destination generation and a verifiable receipt for the transferred mapping. Confirm both on retry and report a recovery conflict if either disappeared. Unfreezing blindly risks two active copies. The earlier immutable-receipt Home model remains a useful narrower control.

## H5

**Primary witness** [effect-key.mjs](effect-key.mjs). Start with one account, no bound customer, an empty provider and a plan. Let `K=orbit-customer-` concatenated with the account ID, `B` the local binding, `R[K]` a remote receipt and `N[K]` the number of committed customer creations. Counting effects independently of replies is essential.

1. A second SQLite connection holds `BEGIN IMMEDIATE` across checkout. The real adapter and SDK POST with key K. The loopback provider stores customer 1 and returns HTTP 200. `Store.setCustomer` fails with SQLite error 5 at the real five-second busy deadline. Release the lock. Now `B=null, R[K]=1, N[K]=1`.
2. Allow the receipt to expire. The provider remembers customer 1. This step models an arbitrary delay by removing just the deduplication entry in the fixture. No local retry deadline is checked.
3. Retry checkout. The wire key and body match byte for byte. The provider commits customer 2, the **first violation**, `N[K]=2>1`. The local binding now names customer 2. Keeping the receipt gives exactly one customer. No SDK override or database content edit was used.

`packages/cloud-control-plane/src/billing.ts:8–17,39–44,125–131` orders creation before binding. `store.ts:72,136–138` writes the binding. Serialization prevents concurrent checkout within that queue but cannot join those two commits. Replacing the local write failure with a lost response produced three automatic SDK attempts and one later retry. All three initial attempts shared one receipt. The same retained/expired comparison gave one/two customers. Finite retention is an explicit environment model. No conclusion about a particular hosted provider's retention policy or production frequency follows.

**Independent user-operation witness.** In [continuity.test.ts](continuity.test.ts), take an archive of a pending Gmail draft. Sending and immediately repeating the same card ID, revision and payload leaves one accepted message. Restore the pending archive and retry. The local HTTP endpoint accepts a second identical body with a distinct message ID. `src/cards/draft-send/cards.ts:127–139,173–203,227–243` checks the local revision and status, both rolled back by restore. `connectors.ts:35–64` submits the message. Here the stable identity is external to the daemon at its client API. The billing trace supplies the stronger provider-visible key.

**Correction.** Record a durable pending operation before sending. On uncertainty, reconcile against a provider identity or require explicit review after the safe retry window. A restored pending draft also needs reconciliation. No client can infer absence of a remote commit solely from an empty local binding.

## H6

**Witness** [call-cut.mjs](call-cut.mjs). One parent chat, one child call, one committed speech turn, no report. An idle engine and deterministic report callback stand in for the model. Production EventLog, CallWords, VoiceCalls, backup and restore execute the writes. A reopened interrupted call enters report generation with the actual words. After the durable `call_ended` marker, before the model returns, create a verified archive and exit the child with code 83. Recover from that archive alone in a fresh home.

The required disjunction is `speechRecoverable ∨ explicitFailure`. On **first completed recovery** the end marker and turn survive, speech rows and report are absent, and `report(c)={state:'writing'}`. A second open yields the same state. Thus both disjuncts are false. The saved-report cleanup conjunct is independent and remains unproved for arbitrary hardware failures.

`src/voice-calls/words.ts:36–47,61–84` stores speech separately. `src/cli-backup.ts:218–240` copies the main database and skills. `src/voice-calls/calls.ts:109–117` only schedules finishing for sessions carrying words. This turn already ended. No live call, report writer, failure entry or retry timer is restored. At lines 254–265 the end marker without a report or failure yields writing. Lines 514–555 install retries only through a write attempt. After startup choose repeated report reads, no new calls. Each read preserves this projection. All queued work can finish and no report job is enabled. This explains the permanent wait under P without hypothesizing an infinite model call.

**Daemon cross-check.** [continuity.test.ts](continuity.test.ts) starts a real voice call through the API and waits for a committed speech turn. The synthetic report model refuses the request. Before backup the API reports failed and the speech database contains the utterance. Stop while waiting for the retry, restore into a fresh home and start with an available model. The API now reports writing, with zero matching words and no model requests. This also demonstrates loss of an existing explicit failure state.

In-place controls cut after each of report append, closure append, word deletion and successful commit. All four converge to one report, one closure and zero word rows. The new failure requires omission of the speech store. It does not demonstrate a broken SQLite transaction.

**Correction.** On recovery, detect ended calls without report, words or active worker. Expose a durable unavailable reason. Preserve the intentional omission of transient speech from backups.

## H7

**Witness** [continuity.test.ts](continuity.test.ts), H7. Use the production mobile state store, client, SSE reader, reducer and an in-process daemon with synthetic input. One empty chat is backed up. Send OLD, let mobile catch up completely, then pause it. Restore the empty chat and send NEW with the same session and endpoint. Assert the replacement history has exactly the same last sequence q and a fresh replay shows NEW.

Resume. The test records successful stream requests with cursors 0 and q. The old entry remains. Send TAIL and wait for the client to reach the exact full-replay cursor with a live link. Full replay shows `[NEW, TAIL]` and the resumed client shows `[OLD, TAIL]`. TAIL is a delivery control. Divergence already exists at the equal-cursor reconnect.

**First divergence and suffix.** `apps/mobile/src/state/chat.ts:133–154,197–245` preserves the existing transcript on pause and calls `apply([],session.lastSeq)` on resume. `api/client.ts:205–219` sends the old cursor. `src/http.ts:1028–1068,1239–1241` reads after it. `apps/mobile/src/state/transcript.ts:54–58` keeps only strictly newer events. At resume the replacement prefix ends at q, so no entry replaces OLD. On a quiet connection with finite current history e, all events have `seq≤lastSeq`. Applying any further such batch or heartbeat leaves the entries fixed. Induction gives `G(view≠fullReplay(e))` along this suffix, refuting F equality. No unprocessed live event, timeout or packet loss is needed. One failing client refutes the two-client statement. This trace makes no claim about desktop behavior or a physical iPhone.

**Correction.** Version history across restore and invalidate cached projections on a mismatch. Alternatively validate a prefix fingerprint before resuming. Merely resetting when the server cursor decreases misses this equal-length fork.

## H11

**Witness** [box-image.sh](box-image.sh). One clean build from the tracked inputs, Linux amd64. `docs/boxes.md:117` and `.github/workflows/ci.yml:112` select this recipe. The Docker build succeeded. Inside the resulting image with networking disabled, the CLI exists and the installed Tailscale preset builds a tailnet server. Its required executable `/opt/orbit/dist/orbit-tailnet` is absent. A second [Linux application build](box-layout.sh) reproduced the omission without the desktop and noVNC layers.

**First violation.** At successful image completion, `requiredHelpers ⊆ installedFiles` is false. `docker/orbit-box-debian13/Dockerfile.dockerignore` excludes prebuilt dist and the Go sidecar. `Dockerfile:5–20` builds the TypeScript application. `package.json:16–20` separates tailnet compilation and `scripts/build-go.mjs:3–10` skips the storage helper on Linux. The remaining application copies do not add the binary. The final copy at lines 34–36 carries that omission into the image. `src/daemon.ts:195–211`, `src/mcp/connectors.ts:172–197` and `presets.ts:298–306` expose the connector. `src/mcp/tailnets.ts:16` resolves that exact path and `tailnet-node.ts:38–46` handles the missing executable. `README.md:170` describes the package expectation. No connector sign-in or external network operation was needed to observe the missing file.

**Correction.** Build and copy the Linux helper, or omit this preset for the box target and document that restriction. Check advertised runtime paths in final images. Desktop installer completeness remains separate.

## H13

**Witness** [migration-history.mjs](migration-history.mjs). Use the actual v11 schema and writer at `a9bbc399bce942df9e03a32c9e10f7e986e1f8d4`. The harness transpiles historical modules in memory, supplies one synthetic provider and fixes the clock only during each decision. One slug, two versions. Approve the first, pull the update, then reject it. The historical overview shows rejected. Both ordered commits can sample the same integral millisecond. The one-millisecond control changes just that gap.

Open through current `openDatabase`. With distinct timestamps, v14 has the skill off. With tied timestamps, the upgrade commits, both historical rows remain, and the effective switch is on. Thus the logical preservation and rollback alternatives are both false. This concerns the skill's own enabled flag. It does not show that a bot ran the skill.

**First violation.** Historical `src/skills/pulled-skills.ts:81–90` writes ISO millisecond timestamps. `src/db.ts:142–154` selects a bare decision along with the maximum timestamp per provider and slug. The tied group selected approval on the tested SQLite build. The disabled row is absent when migration commits. `src/skills/skill-access.ts:54–61` defaults a missing row to on. `test/db.test.ts:185–205` establishes the intended treatment of a rejected update. This needs two conflicting decisions for that tie, without clock reversal, schema edits or corrupted input.

**Correction.** Use a monotone revision for future writes. For existing ambiguous ties, choose an explicit fallback such as leaving the skill off pending review. Row insertion order alone cannot reconstruct all in-place updates. A different SQLite tie choice may mask this trace.

## Finite models and actual runs

[continuity.py](continuity.py) breadth-first explores each finite transition graph, asserts the shortest violating length and checks closure of every failing terminal state for H6 and H7. The counts include all reachable edges, including self-loops. Each start is a reachable fixture prefix described above.

| Model | States | Edges | Shortest trace in this alphabet |
|---|---:|---:|---|
| H4 | 6 | 14 | snapshot, move, restore, retry |
| H5 | 5 | 4 | accept with busy write, expire, retry |
| H6 | 7 | 12 | snapshot during writing, cut, restore and recover |
| H7 | 10 | 14 | restore, replace, resume, drain |

The H4 booleans project backup existence, source freeze, destination placement and this step's success. H5 counts up to two high-level attempts, one cached receipt and committed customers. H6 retains phase, backup availability, words, report and failure. H7 collapses complete equal-sized turns to letters and permits one extra live turn. Start after pause with an empty-chat backup. These models omit other endpoints, concurrent writers, malformed input, scheduler delays and arbitrary failures. Minimality is relative to these starts and grouped operations. No global shortest-path or implementation refinement claim follows. For H11 a single successful build suffices. H13 uses the minimum group size for a conflicting maximum. The executable runs, not model reachability alone, establish the failures.

The earlier immutable-receipt model found no H4 violation in 6 states and 21 edges. Admitting rollback gave a four-step violation. The earlier reducer checks matched replay in 640 schedules per client. Only the history replacement test reached the false prefix assumption. Prefer explicit search to isolate the missing transition, then require an implementation witness at the component boundary.

## Reproduce

Use the [Windows setup](README.md#reproduce-on-windows) and [follow-up dependencies](rerun.md). Use Node 24.24.0 and a Git checkout containing the historical commit. Bash scripts require LF endings. Run from the root with Python assertions enabled. These tests assert today's *failure* observations. A change that fixes one should prompt replacing the corresponding assertion with the intended outcome.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$py = 'audit/.venv/Scripts/python.exe'
& $py audit/continuity.py
node node_modules/vitest/vitest.mjs run --config audit/vitest.config.mts --maxWorkers=1 --reporter=verbose
node --import tsx audit/effect-key.mjs
node --import tsx audit/call-cut.mjs
node --import tsx audit/migration-history.mjs
& $py audit/validate.py
& $py audit/inventory.py
& $py audit/validate.py --matrix
```

The final Vitest run passed 14 checks in four files in 31.47 seconds. Four checks in continuity.test.ts reproduced H4 through H7. The direct scripts reproduced all four receipt schedules, five speech process cuts and two historical upgrades described above. The finite models reached all four expected failures. Run validation before regenerating the inventory to catch source drift.

For H11, use an Ubuntu Linux x64 environment with Docker, BuildKit, Git, npm and access to package registries. In a Linux checkout run `bash audit/box-image.sh`. The script uses the current HEAD, so check the revision. It extracts Ubuntu's docker-buildx package temporarily if the plugin is missing. With a Windows Git worktree run the following in PowerShell 7. The archive avoids Windows worktree path translation inside WSL.

```powershell
$tar = Join-Path $env:TEMP ("orbit-box-" + [guid]::NewGuid() + ".tar")
try {
  git archive -o $tar HEAD package.json package-lock.json scripts tsconfig.json tsconfig.build.json src apps/mobile/relay packages/cloud-control-plane/src/connect-token.ts docker/orbit-box-debian13
  $linuxTar = wsl.exe -d Ubuntu --exec wslpath -u ($tar.Replace('\','/'))
  wsl.exe -d Ubuntu --cd "$PWD" --exec bash audit/box-image.sh $linuxTar
  wsl.exe -d Ubuntu --cd "$PWD" --exec bash audit/box-layout.sh
} finally {
  if (Test-Path -LiteralPath $tar) { Remove-Item -LiteralPath $tar }
}
```

Docker 29.1.3 with Buildx 0.30.1 produced `sha256:49dd3bc244d5cf661bdf73515a28ba1a2c12a425bcc936c386200c6f0da58b18`. The script leaves the untagged image and normal Docker build cache in place. Network inputs and build metadata can vary. The independent Linux application build used Node 24.24.0 and npm 11.21.3. Both checks observed the same missing helper. The Windows inventory and validation ran on 2,096 files and 69 IDs, with 22 PROVEN, 25 DISPROVEN, 5 BOUNDED, 17 TESTED and zero UNKNOWN.

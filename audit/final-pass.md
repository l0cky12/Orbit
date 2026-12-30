# Final pass on 17 tested and five bounded predicates

Windows x64, 30 December 2026, commit `8bbc1424c624e21603fda7f020e8ea1121a8769c`. The [registry](registry.md) keeps the original predicate text. [Evidence by ID](final-pass.tsv) records prior and primary status, programs and observations. This pass adds **15 scoped source proofs and seven counterexamples**. The whole ledger now contains 37 PROVEN and 32 DISPROVEN. Counting signed-off rows does not establish completeness of discovery.

## Reading the results

The semantics J, D, T, I and P in the registry apply. In particular, D assumes ordinary SQLite transactions, constraint enforcement, exact sequence numbers and stable identity redaction. J uses the synchronous component boundaries in each row. An assertion about a completed operation is evaluated after it commits or rolls back. An arbitrary later operation may change that postcondition. A retry does not imply that a random draw must differ from earlier draws. No default fairness, uniform scheduler latency or uniform Unicode release is assumed. Each ID has one primary classification. Individual conjuncts and stronger or weaker alternatives below have their own scope.

Three interpretation choices matter especially.

* F3 takes invalidation to mean that the old review can no longer cancel that item after a committed change. Current-value comparison is a different requirement. Only that distinction accounts for this failure.
* V4 compares the named client and daemon functions across runtimes. The same-runtime result and overflow behavior are given separately.
* B1 counts the nonnegative token values produced by the repository. A signed correction stream would need a separate bound on partial sums. The limit is on the mathematical sum before evaluating floating-point additions.

`lemmas.py` checks abstract subgoals. The correspondence arguments below, including SQLite, JS, Go and Rust semantics, are reviewed source proofs. No compiler, runtime, library, database or entire source language was verified by Z3. The direct programs exercise positive and negative controls. A passing witness asserts the erroneous observation. A future fix should change that expectation.

## Violations ranked by consequence and reachability

| Priority | ID | What failed | Limiting condition |
|---|---|---|---|
| Medium | F3 | An old review can cancel a newly edited message | Text was changed back and the reviewer state survived |
| Medium | C4 | Canceled operation can resolve successfully | Another subscriber stops event propagation |
| Medium | V4 | Two accepted spellings become one on one side only | Different Unicode case tables |
| Low | G1 | Serve returns success after a failed write | Failed writer delayed past test teardown |
| Low | I4 | Quiet delivery missing after recovery | Repeated UUID at two distinct teammate inserts |
| Low | T1, T2 | Immediate duplicate and hourly limit both fail | ISO extended-year boundary in year 10000 |

These are impact judgments. The harness establishes possibility, not estimated production frequencies. No injury to real data or accounts was tested. All recommendations are separate from production code.

## F3

**DISPROVEN for durable invalidation.** Write `usable(r)` for successful cancellation using a saved review of a still-pending row. The durable reading is `G(changedSinceReview(r) ⇒ ¬usable(r))`. Begin with one queue and one item, text A. Review it, edit A to B, edit B back to A using its current revision, then cancel using the original review. All saves and the final cancellation succeed. The first edit makes the old review unusable. The second edit makes it usable again, and the successful cancellation removes the pending item. One intervening edit is sufficient for the refusal control. Two are necessary to return to the original text using distinct-value edits. The extra retirement control in [boundaries.mjs](boundaries.mjs) has no effect on this row.

`src/chat-follow-ups.ts:41–47,59–81,134–146` derives the revision from position, session, message ID, text and selection. There is no edit counter. The original tuple and instance are identical after the return to A. Determinism suffices for equality. `src/home/move.ts:72–79` acts on this decision. The observed immediate A→B cancellation attempt returned false. The example does **not** refute the narrower claim that a review is rejected while the current stored tuple differs. The code checks revision equality. A universal comparison for arbitrary different inputs would require a separate equality-reflection assumption. No such assumption is used here.

**Retirement half.** At lines 98–115 the immediate transaction performs the pending lookup over the entire requested set before any retirement insert. With an initially open empty session and a second pending session it returns the latter ID at that guard. There has been no write to either retirement row, so the first remains open. The witness verifies this with a successful enqueue. If intervening edits should always invalidate review, include a monotone edit generation. If reviewing identical present content suffices, document that behavior instead.

## C4

**DISPROVEN.** [boundaries.mjs](boundaries.mjs) starts with one controller and a pending ordinary promise. Register a first abort subscriber calling `stopImmediatePropagation()`, construct `untilAborted`, abort with the default reason and fulfill the underlying promise. The wrapper fulfills. With the first subscriber omitted, it rejects with AbortError. Both runs service the promise reactions and verify the controller's reason.

At `src/abort.ts:1–8`, the initial aborted check is false. The only subsequent abort path is an ordinary event listener. The earlier subscriber prevents delivery. Fulfillment of the wrapper by the work reaction is the first irreversible violation since a settled promise cannot subsequently reject. The cleanup merely removes the listener. This trace exercises the exported helper with a legitimate shared signal. No existing Meet caller was shown to suppress propagation. On Node, use a cancellation subscription that receives abort despite propagation stops, dispose it on settlement, and check cancellation before forwarding an outcome. This wrapper does not guarantee stopping the underlying work.

## V4

**DISPROVEN across Unicode versions.** [dictionary-skew.mjs](dictionary-skew.mjs) sends one batch with U+A7CE and U+A7CF to an empty dictionary. The unmodified client `readWords` in Node 24.0.0 and 24.24.0 produces identical input lists. The client merge on Unicode 16.0 retains two spellings. The daemon on Unicode 17.0 commits one, U+A7CF. The Unicode 17.0 client also retains one. This is a function-level cross-runtime test. No particular installed desktop WebView is inferred. Two spellings are minimal for this equivalence-class merge.

`app/src/core/voice/dictionary.ts:1–23` and `src/voice/dictionary.ts:6–47` both use runtime normalization, lowercasing and Unicode punctuation. Unicode 17 maps the first letter to the second, while Unicode 16 leaves it unchanged. At the second upsert the newer implementation overwrites the first value. This is the first differing result. On matching key tables with a common canonical starting dictionary and parsed, valid batch, reversing the additions and taking the first per key picks exactly the last incoming spelling, as repeated SQL upserts do. Untouched keys persist. An overflow exception is raised inside the immediate transaction and rolls back *all* writes. The six-input and 500-addition checks in `checks.mjs` confirm both controls. Use the daemon's returned canonical list as authoritative, or version the normalization rules and migrate stored keys.

## G1

**DISPROVEN in the stated timed fixture.** [answer-cut.py](answer-cut.py) first runs the unchanged test. A temporary Go build overlay then schedules a delay immediately after `Encode` has returned `io.ErrShortWrite`, before the failure notification is sent. The test retains its original five-second timeout and deferred pipe closes. A deferred observer, installed ahead of those defers, collects the buffered return after they run. It releases the delayed writer. No return value or timeout is fabricated.

One request suffices. `sidecar/tailnet/node.go:53–63` detects the write failure. The failed goroutine is delayed. At `node_test.go:49–80` the fixture times out and closes the request writer as it unwinds. The input scanner at `node.go:157–180` can now see ordinary EOF and return a nil error. The `closed` select arm at lines 83–98 receives it while the failed writer has yet to send. The deferred close runs, but `serve` returns nil. That return is terminal and falsifies the error conjunct. In the instrumented run the test timed out at 5.02 seconds and the observer recorded nil. The ordinary control passed in 0.52 seconds.

The channel delay represents a finite preemption. Removing the observer and delaying test cleanup after pipe closure admits the same order. This is not evidence of a hang with input held open forever. With only the write error ready, serviced scheduling and terminating closes, that branch returns an error. Decide precedence between concurrent EOF and output failure. If an error must win, synchronize completion with already-started writers before reporting success.

## I4

**DISPROVEN under the registry's repeated-draw model.** [last.test.ts](last.test.ts) uses the original two-bot fixture and three tool calls from `test/multi-agent-crash.test.ts:10–39`. The first child dies before append 3 through `test/crashing-daemon.mjs`. This is the earliest requested cut. Restart and retry the same turn. [repeat-inbox.mjs](repeat-inbox.mjs) chooses two valid UUIDv4 samples specifically at the teammate inbox inserts. All other draws are delegated. Only equality of the two chosen values differs in the control. There is no database mutation by the test.

`src/multi-agent/orchestrator.ts:136–153` assigns distinct logical keys to the priority and quiet requests. `schema.ts:25–39` requires both the physical ID and deduplication key to be unique. `inbox.ts:39–46` suppresses only duplicate logical keys. The priority row remains even after completion. The quiet insert's physical ID conflicts. That insert fails, and the calling operation records a terminal tool error. At the observation point the expected vector of (worker results, priority deliveries, quiet context copies, completed workers) is (1,1,1,1). With the repeated draw it is (1,1,0,1). The database also contains no quiet row. The settled fixture has no queued copy left for a further turn. An idle continuation cannot recreate it. Distinct draws give the expected vector.

Two inserts are necessary for this collision. This does not show a loss with guaranteed-unique identifiers. If that possibility must be handled, regenerate on a physical ID conflict while preserving the same logical key. The actual probability of repetition was not measured.

## T1

**DISPROVEN for the duplicate conjunct.** One unpaused event routine, one matching webhook key, limit one, no cooldown and a synthetic synchronous post. [boundaries.mjs](boundaries.mjs) calls ingest at UTC January 1 of year 10000, then at +1 and +2 ms. First post throws. Counts (seen, runs, events) remain (0,0,0). Retry succeeds with (0,1,1) instead of (1,1,1). The identical event then returns matched with (0,2,2) instead of duplicate. Year 9999 gives (1,1,1) and duplicate. No clock reversal is involved.

`src/triggers/triggers.ts:16–26,39–55,91–105` stores ISO text and compares to a ninety-day cutoff. The new string starts with `+010000` and sorts before `9999`. Thus pruning on the first successful commit deletes even the row just inserted. The first visible violation of the duplicate answer is the next matching ingest. The failed-post half follows from `src/routines/routines.ts:266–269,297–309` inserting inside the outer transaction and propagating the throw. Normal rollback restores all three SQL counts. No rollback of outside effects is implied.

## T2

**DISPROVEN with and without pruning pressure.** In the preceding two successes the second match is only one millisecond later. In a separate run put 201 fresh nonmatching events between the successes. Each returns filtered. A different matching key is admitted at +203 ms, 202 ms after the first match. Year 9999 returns rate_limited. The counts at year 10000 are (0,2,200), compared with (203,1,201) at year 9999.

At `src/triggers/triggers.ts:78–105` the one-hour cutoff is still in 9999, so the matched timestamp fails the strict text comparison even before eviction. The day guard also misses it when pruning. The second admission first violates the cap. For ordinary fixed-width UTC timestamps over both cutoff windows, lexical order agrees with time. A match younger than one hour is also younger than one day, cannot be pruned by the count rule and makes the count at least one. That induction explains why ordinary flood tests pass. Store integer time for comparisons or explicitly enforce a sortable date domain including cutoffs. Neither trace is a current-calendar outage.

## Implementation proofs

Each proof below is for the exact fields and transitions specified. The [machine subgoals](lemmas.py) check selected local algebra, not the source-to-formula translation. Earlier controls are retained in [checks.mjs](checks.mjs) and [native.py](native.py). The additional direct checks are in [induction.mjs](induction.mjs).

## D1

**PROVEN.** For successful normal file-backed opens and closes of the same database without intervening replacement, let E be the ordered committed event tuples. A fresh version is 0. `src/db.ts:158–192` has fourteen migration entries, including the initial schema as one entry. Lines 203–214 run the suffix and set the version to the length in the same immediate transaction. Failure cannot be a successful fresh open. At 226–238 an already current database skips migration. Permission and journaling operations do not rewrite logical tuples. Each committed append extends E by E1, and an ordinary rollback preserves E. SQLite normal persistence makes close/reopen a stutter on E. Induction over these operations yields version 14 and exactly the old tuple sequence at each reopen. This concerns stored events, not optional attached words, recovery after a failed disk write or a historical upgrade. The new check compares all fields of 199 events across reopen.

## D3

**PROVEN.** For an existing visible routine and the isolated synthetic stop hook, take the seven child multiplicities from D2 plus run count. Stop only resolves or rejects. At `src/routines/routines.ts:133–135,188–199` entry adds an in-memory removal marker. Rejection from any awaited stop transfers directly to finally before either DELETE. No other writer changes the counts, and deleting the marker restores visibility through get. On successful removal the first DELETE eliminates every run for this ID. The second removes its parent and D2's seven nonnullable cascades empty each child projection. Both deletes commit together. The marker is removed on either exit. This does not constrain unrelated effects by a real stop implementation. All eight control counts start positive.

## E3

**PROVEN.** Project `chat_pending` to the set P of (session, turn) keys, initially empty. `src/chat-tables.ts:26–53` creates the composite uniqueness constraint and two AFTER INSERT triggers. A committed pending without notice makes the JSON null test true, inserting k, hence `P'=P∪{k}`. A matching cancel or start deletes precisely k, hence `P'=P∖{k}`. Other event kinds leave this projection unchanged. Uniqueness failure aborts the statement, and the containing append transaction at `src/events.ts:204–222` restores the prior state. Apply the transitions in insertion order, including within batches. A later cancel can override an earlier pending. Two equal turn IDs in different sessions verified the frame condition.

## E4

**PROVEN.** A serial chat has one creation followed by start/end pairs and possibly an outstanding start. Compare exactly (active ID, last turn ID/status/reason, origin, title, session selection, last sequence). Creation fixes the three metadata fields. In `src/session.ts:63–101,163–170` every end unconditionally overwrites the last turn and clears active. A start sets the active ID without changing the last turn. Thus the last end erases every relevant difference between the preceding full prefix and creation alone. Applying the same suffix preserves equality by induction. `src/events.ts:192–201,224–236` selects creation and the suffix starting at the maximum positive end sequence. Both keep the same last row. Without an end, or on validation failure, it returns the full read. Identity redaction and chat origin make loading identical on shared rows. This does not establish equality of hidden model memory, tool history or concurrent turns. The new check compared 192 prefixes in two interleaved sessions.

## C2

**PROVEN.** In the finite workload of C1, every submission is initially outside the queue. `src/task-capacity.ts:19–65` checks a pre-aborted signal before enqueue. Otherwise the waiter is either removed by pending cancellation or granted exactly once. Removal rejects before the work continuation. Grant removes the waiting item, synchronously detaches the listener and increments the counters before resolving. An already-aborted signal is sticky. The second check in the continuation dominates the only work invocation, even if delivery of a pending abort was suppressed. The check itself lies inside try. Its throw, work rejection and work success each pass through exactly one release. C1 gives nonnegative counts, one per grant. Waiting and granted jobs cannot have settled without removal or release. Thus after all submissions settle the waiting list and count are zero. Zero key counts are deleted. The owner order contains exactly the owners with waiters, by insertion once, rotation only if another waiter remains and filtering on last removal. Hence both collections are empty too. This is conditional on settlement, without an independent progress assumption. The model checks nine local states and eleven edges. The concrete suite spans 1,024 schedules.

## F1

**PROVEN.** One owner and session, ordinary sequential queue methods, constructor restart and the reference transitions in [proofs.md](proofs.md). Induct on the state (seen IDs, live subsequence of insertion order, pause, retirement). Initially both collections are empty, pause false and the session open. `src/chat-follow-ups.ts:10–38,83–177` uses position as an integer primary key, never deletes queue items under these methods and has a unique owner/session/ID constraint. An unseen open enqueue inserts above the maximum position, while a seen ID conflicts and is a no-op even if canceled. Both return true. Retirement is the only false branch. Cancellation nulls text and selection without moving the row, clearing pause exactly when empty. Edits leave order and membership unchanged. View selects nonnull text in numeric position order. Explicit pause is gated by nonemptiness. Reconstruction recomputes it from nonemptiness. Failed retirement with pending rows leaves the state unchanged. Otherwise a reversible marker persists until matching restore or finalization. Finalization is absorbing. The dispatch loop at 182–203 consumes the first unpaused live item by the same cancellation transition on started or duplicate. This proves preservation for arbitrarily many operations in the specified SQL domain. No cross-client linearization claim is made for separately executed reads.

The prior depth-four tree checked 4,680 nonempty paths on two IDs. The new differential explorer keeps all tombstones and their order, projects out revision strings and numeric gaps, and runs every transition through the real queue with rollback between branches. It reached 174 projections and 2,088 edges for three IDs and twelve operations. Maximum shortest path length was seven. No projected-out field appears in a guard of these twelve operations. The finite graph would not by itself justify arbitrary ID counts.

## I2

**PROVEN.** Start from the current inbox rows. At `src/multi-agent/schema.ts:25–40` the dedupe key is unique. `inbox.ts:39–46` ignores that conflict. Any other constraint failure aborts the insert. Neither can change the load count at 88–90. This concerns a key still present, since a dropped row no longer supplies a conflict. At 60–66 the inner query selects the unique minimum sequence among waiting waking rows for that session. Only then does the outer predicate ask whether that room reference has an outstanding route. If so, filtering that singleton returns nothing, never the second row. Resolution, dropping or completing the first item can change the premise. Each next lookup satisfies the same argument afresh. No claim about quiet rows or different seats follows.

## I3

**PROVEN.** For a fixed member with one initial seat, project `room_seats` to the member plus auxiliary lanes. On serialized calls to `src/multi-agent/lanes.ts:24–60` the reserved, free and least-loaded branches insert nothing. Only the strict length-below-three branch inserts one lane. The synchronous session factory does not itself add seats. Failure adds no lane. Induction gives at most three, including arbitrarily many busy picks. For any matching existing row, the only seen update in this method is SQL `MAX(seen_seq,x)` on nonnull exact sequence numbers, once per backing table. Nonmatching rows are unchanged. This is a postcondition of completed calls, without a claim that a pair of independent daemon writers shares a lock between counting and insertion.

## L1

**PROVEN.** From empty storage with the same accepted key, distinct nonnull scopes a and b and sufficient budget, `src/memory.ts:125–151` first creates two scoped rows. For the global save SQL equality to a null parameter never selects a scoped row. The existing lookup can return only a global row. The DELETE removes all nonnull scopes for the key. The update branch retains the existing global row, otherwise exactly one is inserted. Starting empty, the same serialized lookup and insert preserve at most one global row by induction. After a successful commit exactly one remains. The `scope IS NULL` disjunct at 50–58 includes it for c. This proves list visibility. Truncating a rendered context under a smaller budget is a separate operation.

## Q4

**PROVEN.** Let S be the relation before replacement. `packages/cloud-control-plane/src/store.ts:36–43,98–111,166–173` begins an immediate transaction before deleting account rows. Subsequent inserts use a plain primary key without conflict suppression. The first duplicate of an already inserted key or another account's retained key raises before COMMIT. The catch executes ROLLBACK. By SQLite transaction semantics the entire sequence of provisional deletes and inserts maps back to S, regardless of the number of successful provisional inserts. A failure to begin performs no mutation. Rollback failure or power loss is outside D. Twelve different duplicate positions preserved both original subscriptions.

## V3

**PROVEN.** With CallWords attached, first commit call creation separately. The trigger in `src/chat-tables.ts:5–14` records a call child. The next append in `src/events.ts:204–222` sees this origin before the loop. `src/voice-calls/words.ts:7–20,36–64` returns a distinct turn object with empty text and context, causing the same transaction to insert the original body in the attached table under the newly assigned sequence. For that event, specific read joins by session and sequence at `events.ts:289–291,323–330`. Global read at 367–370 loads only the main body. Parent chat at 68–69,344–351 excludes the call's turn because it is not a tool event. Forget at `words.ts:48,76–78` deletes all words for the call, so the next specific read falls back to the empty body. Stable redaction and no intervening report or erasure before the specified step are essential. No same-batch creation guarantee is inferred.

## B1

**PROVEN.** Included values are those passing the filter, week, day and non-null gates of `app/src/core/usage.ts:65–91`. `src/usage.ts:41,117` supplies nonnegative counts. Under the stated integer and safe-sum hypothesis each partial sum is between zero and the mathematical total and therefore exactly representable. Start with total zero and an empty map. Every included value t increments exactly one keyed group and the total by t. Every other iteration preserves both. Even colliding display names or group keys cannot duplicate a summand. Sorting and relabeling preserve the multiset of totals. For at most nine groups summary is identity. Otherwise the first eight and all remaining groups form a disjoint partition at lines 105–120. Replacing the tail by its exact sum preserves the total. The direct check uses BigInt as reference at sizes 0, 1, 8, 9, 10 and 31, reaching the safe integer limit for every nonempty case.

## S1

**PROVEN.** For `data:é\n\n: p\n\n` and any string partition, after each chunk the emitted list is exactly the decoded complete LF frames and the stored suffix is everything after the last consumed delimiter. Initially both are empty. At `apps/mobile/src/api/sse.ts:4–14` CRLF replacement is identity on this alphabet. Concatenating the residual and splitting on double LF finds every newly complete frame, including a split delimiter. Popping the last element saves precisely the residual, including an empty tail after a terminal separator. Only the first frame has a data line, producing exactly é. This induction removes any dependence on the 4,096 concrete partition checks.

## S2

**PROVEN.** In `src-tauri/src/sse.rs:17–46` the pending bytes are initially empty and contain no complete delimiter after a feed. For old length n any new pair starts at or after `max(0,n−1)` because otherwise both bytes were already scanned. That is exactly the saturating resume offset. Each successful search advances the start by the full two-byte delimiter, emitting data for only that complete frame. The remaining search region strictly decreases. Draining the processed prefix restores the invariant. UTF-8 continuation bytes of é cannot equal LF and decoding occurs only on complete frames, so even cutting inside é preserves it. The terminal heartbeat contributes no data and leaves zero bytes. All 8,192 byte partitions were separately executed against the extracted Rust implementation.

## U1

**PROVEN.** For the fixed eligible manifest and build, the absent, killed, current and no-build returns in `infra/update-worker/src/decide.ts:23–41` are unreachable. The only remaining branch computes `r=100 ∨ (k≠null ∧ k<r)`. For identified integer buckets 0 through 99 this is membership in the half-open interval or full rollout. For anonymous clients it reduces to full rollout. No percentage outside 0 through 100 is needed. The solver encodes null as −1 and compares against integer interval membership. For an independent check, identified offers sum to 0+1+…+100 = 5,050 and the one anonymous full rollout gives 5,051 of 10,201 decisions. No statement about how buckets are assigned is implied.

## Reproduce the final pass

Use the [root setup](README.md#reproduce-on-windows) with Node 24.24.0, the root lockfile, audit, desktop and cloud dependencies, the Windows storage helper, Python with the pinned solver and parsers, Go 1.27.4 and an available Rust linker. These commands start at the repository root in PowerShell 7.3+. The second Node executable is temporary and used only for the pure client dictionary module. No native SQLite dependency is loaded into it. On other platforms supply a local Node 24.0.0 binary as that argument. Run with Python assertions enabled.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$py = 'audit/.venv/Scripts/python.exe'
& $py audit/validate.py
& $py audit/lemmas.py
node --import tsx audit/checks.mjs
node --import tsx audit/induction.mjs
node --import tsx audit/boundaries.mjs
$unicode = Join-Path $env:TEMP ("orbit-unicode-" + [guid]::NewGuid())
npm install --prefix $unicode --no-audit --no-fund --ignore-scripts node-win-x64@24.0.0
node --import tsx audit/dictionary-skew.mjs "$unicode\node_modules\node-win-x64\bin\node.exe"
& $py audit/native.py
& $py audit/answer-cut.py
node node_modules/vitest/vitest.mjs run --config audit/vitest.config.mts --maxWorkers=1 --reporter=verbose
& $py audit/inventory.py
& $py audit/validate.py --matrix
```

The Go driver expects the overlay test to fail and checks the ordered error, timeout and nil return markers. The driver itself must exit successfully. Vitest builds the daemon in global setup. I4 kills only a child using the existing crash fixture. The Unicode command leaves its npm tools directory in the temporary folder.

### Recorded observations

* All 18 Z3 premise checks were satisfiable. All 18 negated implications under those premises were unsatisfiable. C2 also reached both canceled and successful terminal states. See [model](lemmas.py).
* [Direct baseline checks](checks.mjs) passed. [Additional checks](induction.mjs) compared 199 events, 192 view prefixes, 2,088 queue edges, 12 rollback positions and six token partitions. The initial queue exploration took 361 ms. The graph fits the finite projection. Prefer the induction for arbitrary fresh IDs and the graph for catching divergence in real SQL.
* [Boundary witnesses](boundaries.mjs) reproduced both abort outcomes, the A→B→A review outcome, and two trigger schedules each with a year-9999 control. [Dictionary comparison](dictionary-skew.mjs) returned counts 2, 1, 1.
* [Native parser](native.py) passed four Rust tests including the complete byte-partition test. [Go driver](answer-cut.py) reproduced the nil result and passed its unchanged control.
* The audit Vitest run passed 16 tests in five files in 56.49 seconds including both I4 variants. The [validator](validate.py) joined the current ledger for 2,096 paths with all 69 IDs. The aggregate counts include earlier audit results, which were not all independently rerun in this pass.

### What remains outside these results

There is no proof of exhaustive invariant discovery. No universal claim is made about independent database writers racing a lane pick, arbitrary token corrections, cross-file power failure, all Unicode releases, or a fixed upper bound on goroutine scheduling. The current-content interpretation of F3, the intended meaning of an interrupted output during teardown, and whether deployed clients may use different Unicode tables are specification choices. The counterexamples should be reviewed against those choices before production changes.

# Original reproduced violations

The [follow-up report](followup.md) adds ten failed predicates across eight scenarios. This file and witnesses.mjs describe the first pass.

Ranked by plausible impact first, with exposure noted separately. There are nine failed predicates in six groups. Each is a functional correctness finding. The traces below start after the common empty-store or ordinary session setup. Minimality is relative to the specified API, event shape and metric, not to every path through the application. Source line numbers are for 8bbc1424. Run all with `node --import tsx audit/witnesses.mjs`. The baseline mode requires the observed failures. Add `--regression` for the intended contracts. That command currently fails by design and lists all nine IDs. No fixes have been applied.

## 1. High impact, rare prerequisite — A2 and A1, silent replacement of an earlier attachment

**Expected.** A successful save returns a stable reference to those bytes until deletion. A collision must allocate another path or fail without changing the first file. The regression harness assumes retry and success.

**Minimum trace.** Empty attachment store, no concurrency. Accept one-byte file A with name a.txt. Return the legal four-byte draw 00 00 00 00. Save one-byte B under the same name with that same draw. The first path initially yields A and afterwards yields B. Both successful calls returned attachments/00000000/a.txt. Two saves are necessary to invalidate a prior successful reference. With independent uniform draws and a fixed same name the probability for this pair is 1/2³². The experiment establishes possibility, not incidence.

* **A2.** src/attachments.ts:47–50 chooses the path then calls Workspace.write at src/workspace.ts:188–212. On Windows sidecar/tailnet/cmd/orbit-storage/files_windows.go:105–106,169–201 promotes the second temporary file by rename. The first violation is successful replacement, not the draw. The witness runs the real built storage helper in a fresh directory, overriding only two four-byte draws in its isolated Node process.
* **A1.** app/src/components/chat/attachments.ts:50–60 and app/src/core/attachments/store.ts:29–46. The second IndexedDB put commits at the same key. Both reads give Qg== instead of QQ== and Qg==. The witness calls the actual file checker and store functions with fake-indexeddb. This is a storage-API counterexample under standard put semantics. An installed browser was not exercised. The browser build and daemon store have independent namespaces.

**Minimal correction.** Use insert-only add in IndexedDB. In the daemon reserve a new directory or use an atomic no-replace publish on each OS. Retry only collisions with a fresh draw and a finite retry limit. Preserve the eight-hex-digit format recognized by src/attachments.ts:12 and app/src/core/attachments/files.ts:95 unless migrating readers. A larger random space alone is not a uniqueness proof.

## 2. High impact — V1 and V2, voice request lost during an action

**Reachability.** audit/voice.test.ts runs a fresh in-process daemon, registers a bot, starts a standard call, holds an ordinary workspace read and submits one aside with the HTTP turns route at src/voice-calls/routes.ts:8,19–24. Only file timing and provider replies are controlled. src/voice-calls/calls.ts:143–181 starts a separate session. Release the main read and inspect the actual next provider request through src/engine.ts:472,510–515 and calls.ts:275–285. A shorter control arrives intact. The route accepts 20,000 characters, so these samples are within the input domain. No microphone or external provider is involved.

**V1.** Keep the side reply pending. One input of 3,994 ASCII x characters becomes exactly 4,000 bytes with the six-byte User prefix. No newline is needed for one line. src/voice-calls/transcript.ts:25–36 subtracts 4,001 at line 29, takes the overflow branch and emits only [earlier part left out]. Expected the complete request. The main model receives none of the user's words. A one-line input of 3,999 bytes fits. A longer clipped line can hit the same boundary. This is a context omission, not deletion of the underlying event.

**V2.** Let the aside finish before releasing the main read. Sixteen x characters and 3,972 y characters produce a 22-byte user line and 3,977-byte reply. The joined pair is exactly 4,000 bytes. After charging two separators the selector rejects the first line and adds a 23-byte marker without checking space at line 31. It returns 23+1+3,977=4,001 bytes, dropping a request even though both lines fit. The two-line minimum for this overflow is a sum of 3,999 line bytes. At 3,998 the loop never enters the marker branch. One line alone cannot overflow the output budget. proofs.py checks these bounds. Interjection wrappers at transcript.ts:47–49 are excluded from the budget.

**Minimal correction.** Charge separators only between retained lines. Emit an omission marker only when its complete cost fits, or define an explicit policy to reserve space before line selection. Never displace an exactly fitting complete transcript with a marker. The integration test asserts the baseline behavior and should be inverted on correction.

## 3. High impact — N1, a scheduled message with additional words can be silenced

One new cron session, one completed turn, no failed step, one assistant text block containing “Nothing to report. 火”. The final character means fire. An alert should contain the extra information. Both full replay and EventLog.readForReply return histories for which alertFor returns null. “Nothing to report. Fire” produces an alert and the bare sentinel produces none. One additional letter suffices and one completed turn is necessary. No remote notification channel is needed.

The scheduled prompt at src/engine.ts:119 requests the exact sentinel alone. The test at test/notifications.test.ts:263–267 checks additional English words. In src/notifications/alerts.ts:30,63–65,82 the ASCII-oriented non-word matcher consumes the Chinese letter. The first violating decision is the completed-turn null return. src/notifications/notifications.ts:164–181 then stops before fan-out. Whether a remote model emits such text is not measured.

**Minimal correction.** Compare the trimmed response to the exact sentinel. If stylistic variants should also be silent, specify allowed punctuation and case changes. Test Arabic, Han and accented letters along with positive controls.

## 4. Medium — R4, a weekly reminder changes time beyond the DST gap

Create a valid message-backed reminder for Sunday 1 March 2026 at 02:30 America/Chicago, weekly on Sunday. Mark it done at that occurrence. On 8 March, 02:30 does not exist and the application chooses 03:00. Mark that occurrence done. On 15 March, 02:30 exists. The application schedules 03:00 (08:00Z) instead of 02:30 (07:30Z). This is two completions, the first possible observation on an ordinary week after the exceptional one. The test uses Reminders.act and the persisted versions, including its normal validation, at src/reminders/reminders.ts:119–155,179–198.

The first destructive transition is src/reminders/plan.ts:124 writing the gap-adjusted timestamp back to plan.at. Line 120 then infers the new minute from it. Existing tests at test/reminders.test.ts:159–168 check weekly completion and DST for linked tasks separately. They do not check this sequence.

**Product decision.** R4 assumes weekly means keep the originally chosen wall-clock time on normal days. If each completion intentionally rebases the series, the reproduced drift is the current contract. Under the wall-clock interpretation persist the requested minute separately, with a fallback for old plans. The choice between skipping and shifting a missing occurrence is independent.

## 5. Medium — R1, stale interval preview disagrees with the daemon

Create a 60-second interval at 00:00:59.999 UTC on 1 January 2026. Its next planned time is 00:01:59.999. Keep the editor open or hold that snapshot. Evaluate the unchanged draft at 00:02:00.000, then tick the daemon at that same instant. The first future preview is 00:03:00.000. The committed next run is 00:02:59.999. With minute-only labels these are different displayed minutes. One stale millisecond is minimal on an integer clock. Other phases can give errors approaching a full period.

apps/mobile/src/routines/RoutineEditor.tsx:53–58 supplies the unchanged plan. schedule-preview.ts:29–32 first discards the overdue anchor and counts from now. ScheduleBuilder.tsx:92–119 labels the result as the next runs. src/routines/schedule.ts:16–21 and src/routines/routines.ts:271–295 preserve phase and coalesce missed slots. The witness calls both scheduling functions and Routines.tick with an engine stub for the new turn. No device UI was used.

**Minimal correction.** For unchanged overdue schedules compute p + (floor((now−p)/E)+1)·E. Keep the existing future-plan case and use now+E only when creating or replanning. This concerns planned slots, not a promise to run while an earlier task is active.

## 6. Low — M1 and M2, Unicode truncation breaks well-formed text

* **M1.** One unsigned chat response consisting of 448 ASCII a characters, 😀 and b. The 451 UTF-16 units pass the length guard at src/meet/notes.ts:91. slice(0,449) retains half the emoji then appends an ellipsis. The result supplied to src/meet/meeting.ts:303–305 is ill formed. Length 450 never enters that branch.
* **M2.** One successful model reply of 15,999 ASCII b characters followed by 😀, returned to MeetingNotes.ask with a single caption. The unpaired high surrogate first appears at src/meet/notes.ts:206. The returned text for meeting.ts:172 or 328 is ill formed. A length of 16,001 UTF-16 units is the minimum for that truncation. The model is synthetic. No claim that a particular configured model produces that length.

Both expect well-formed output and both fail String.isWellFormed(). A later encoder may replace the damaged character. The exact remote rendering is unknown. Use a shared UTF-16 length cap that backs up one unit when a cut divides a pair and reserves the ellipsis where needed. Grapheme-preserving truncation would be a separate product choice.

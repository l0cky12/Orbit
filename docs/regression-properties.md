# Regression properties

The baseline is `8bbc1424`. The first five tables record 96 behaviors that
failed against pre-fix code and passed with new or expanded tests. Another
20 behaviors reproduced with existing tests. Nine more checks caught a
simulated regression. The additional table covers the final 18 fix commits,
including shared fixes, compiler checks and platform-specific tests.

## Room mentions, exports, search and scheduling

| Fix | Test file | Property and observed pre-fix failure |
| --- | --- | --- |
| 0708359f | test/room-mentions.test.ts | Roster order cannot resolve a duplicate name. Two bots received the same mention. |
| 0708359f | test/room-mentions.test.ts | A speaker command requires a unique match. Two bots named Pip produced no conflict. |
| 0708359f | test/room-mentions.test.ts | A removed recipient must trigger an absence error. The old parser silently ignored it. |
| 0708359f | app/test/rooms.test.mjs | A selected mention follows prefix edits. Inserting an emoji and space lost the selection. |
| 0708359f | e2e/rooms.spec.ts | Find highlights the exact text across a mention boundary. Searching from the mention into the next word returned no matches. |
| 30b549ee | app/test/artifacts.test.mjs | Mixed-width titles must fit a 255-byte filename. Counting characters allowed oversized names. |
| 30b549ee | app/test/export.test.mjs | Raw HTML must close before the next author. An unfinished PRE swallowed the boundary. |
| 30b549ee | app/test/export.test.mjs | An indented literal fence cannot close the outer block. Four spaces suppressed the real closer. |
| 30b549ee | app/test/export.test.mjs | A fence after leaving a list starts a new block. The list consumed its opening delimiter. |
| 30b549ee | app/test/export.test.mjs | Carriage returns and line feeds must produce equivalent block boundaries. Lone returns hid the opening fence. |
| 30b549ee | app/test/resend.test.mjs | Inline code survives emphasis. Copy changed `x * y` to `x  y`. |
| 30b549ee | app/test/resend.test.mjs | Fenced code retains indentation. Copy stripped a leading space. |
| 30b549ee | app/test/resend.test.mjs | Bold prose cannot consume exponent operators across lines. Both powers lost their operators. |
| 30b549ee | app/test/palette.test.mjs | Local and indexed code searches agree. Searching for `tide_report.zip` lost the match. |
| 30b549ee | app/test/palette.test.mjs | Batch boundaries cannot change the visible target of a queued turn. The started event had no target. |
| 30b549ee | app/test/search-jump.test.mjs | Snippet edges preserve complete code points. A cut left an unpaired surrogate. |
| 30b549ee | app/test/schedule-builder.test.mjs | Editing the time preserves ranges ending on Sunday. MON-SUN retained only Monday. |
| 30b549ee | app/test/schedule-builder.test.mjs | Invalid hours cannot alias valid ones. Hour 24 compared equal to noon. |
| 30b549ee | app/test/schedule-builder.test.mjs | UTC second-level previews advance strictly past now. Second zero returned no next run. |
| 3b5d3485 | app/test/schedule-builder.test.mjs | Zero intervals remain invalid across units and padding. Every 0 seconds parsed as an interval. |
| a5ee2cb0 | app/test/routines-reset.test.mjs | After reset only fresh callbacks may update routines and runs. The first stale delivery restored both. |
| 16ae9dcb | test/gmail-desktop.test.ts | Incomplete local settings preserve the packaged client. A partial override returned null. |
| 39b0b8a3 | app/test/boxes.test.mjs | VM notes describe the platform even without an engine version. An empty version yielded an empty note. |
| c5849cc1 | tools/visual/saving.mjs | Returning from host setup or assignments retains the latest explicit scan. Returning from Add host reset the status to the initial scan. |
| ce29cb40 | app/test/markdown.test.mjs | A streamed table requires matching column counts. A one-column delimiter created a table under two headers. |
| ce29cb40 | app/test/backup.test.mjs | Importable parts preserve message order and content across UTF-8 widths. Three messages produced a single 2,250,565-byte file over the 2 MiB limit. |
| ce29cb40 | app/test/memories.test.mjs | Count-limited downloads must round-trip every fact. Exports of 1,001 and 1,002 short facts lacked a split warning. |
| ce29cb40 | app/test/memories.test.mjs | Byte-limited downloads must round-trip every fact. Even below 1,000 facts the old exporter missed the 1 MiB limit. |

## Desktop and native shell

| Fix | Test file | Property and observed pre-fix failure |
| --- | --- | --- |
| ce29cb40 | app/test/draft-send.test.mjs | Leaving during any field edit must serialize saves. Two writes started before the first acknowledgement. |
| ce29cb40 | app/test/draft-send.test.mjs | Resolving a field conflict preserves disjoint edits and stops the stale send. The original sent the draft. |
| ce29cb40 | app/test/question-card.test.mjs | A failed question cannot obscure later tool activity in any of 32 event partitions. The card stayed at Waiting. |
| ce29cb40 | app/test/resend.test.mjs | Ask again follows the right prompt for all six completion orders and seven replay splits. Order acb selected c instead of b. |
| ce29cb40 | app/test/shell-documents.test.mjs | Unreadable keys reject reads, writes and removals across refreshes. A read returned normally. |
| ce29cb40 | app/test/shell-documents.test.mjs | Failed recovery with zero, one or three previous copies must report unsaved. The old reader reported unreadable. |
| ce29cb40 | app/test/library.test.mjs | Equal names retain their input order when sorting either way. Ascending order reversed a tie. |
| ce29cb40 | app/test/model-picker.test.mjs | Keys used to compose text leave the selection alone with or without Ctrl. The picker consumed input. |
| ce29cb40 | app/test/native-subscriptions.test.mjs | Reset releases late subscriptions even after 100 deletions. The first subscription leaked. |
| ce29cb40 | app/test/onboarding.test.mjs | Disable any prefix of configured models and respect the remaining choices. A disabled model won. |
| ce29cb40 | app/test/quick-chat-reads.test.mjs | Changing focus or Bot must report only the visible chat. The previous Bot was marked read. |
| ce29cb40 | app/test/reminders.test.mjs | Only the active chat suppresses a due reminder. A focused room suppressed the notice too. |
| 90182dca | app/test/security.test.mjs | Approval previews expose controls and preserve both ends of a command or file. The old preview stayed collapsed. |
| dba05340 | app/test/bot-voices.test.mjs | Changing voice packs cannot bring back retired voices. Kokoro still offered am_santa. |
| 2025cf00 | app/test/providers.test.mjs | Each retry clears the previous startup error while checking. The first error remained visible. |
| 1342f905 | app/test/voice-call.test.mjs | Silence reaching 90 seconds must show Still working and keep the call open. The status remained Thinking. |
| 26abacbf | app/test/rooms.test.mjs | A refused room or worker form leaves the reason visible outside the card. Dismissal showed no notification. |
| 817cb5e4 | src-tauri/tests/windows.rs | Only exact about:srcdoc navigation belongs in the embedded viewer. Even that address was refused. |

## Mobile and cloud

| Fix | Test file | Property and observed pre-fix failure |
| --- | --- | --- |
| ce29cb40 | apps/mobile/test/message-actions.test.ts | Ask again follows the final reply for every three-turn completion order. Order acb chose c instead of b. |
| ce29cb40 | apps/mobile/test/address.test.ts | Bare host names retain explicit ports across slash and whitespace variants. cafe:7718/ failed. |
| ce29cb40 | apps/mobile/test/lib.test.ts | Rounding across minute boundaries must carry the minute. The formatter emitted 60.0 s. |
| ce29cb40 | apps/mobile/test/drafts.test.ts | A failed read must stay visible until changes can be merged. The old state reported saved. |
| ce29cb40 | apps/mobile/test/drafts.test.ts | A delayed outbox failure cannot post the original or erase newer drafts, even for identical text. The original posted. |
| ce29cb40 | apps/mobile/test/drafts.test.ts | Room completion clears only the matching draft. A later edit and a change back to the initial text were both lost. |
| ce29cb40 | apps/mobile/test/connection.test.ts | Keep unreadable outbox data intact and retain malformed rows alongside new entries. A later save destroyed data. |
| ce29cb40 | apps/mobile/test/backup.test.ts | Repeating any incomplete prefix of the history must fail. The reader accepted a partial chat. |
| ce29cb40 | apps/mobile/test/inbox.test.ts | Transient responses preserve the image for retry. A 408 lost it. |
| ce29cb40 | apps/mobile/test/inbox.test.ts | Restart after acceptance must not open a second chat for the same request. Three distinct request IDs each duplicated a chat. |
| ce29cb40 | apps/mobile/test/local-call.test.ts | Each partition of six tool events must speak only the final answer once. All 32 partitions failed. |
| ce29cb40 | apps/mobile/test/vault.test.ts | Distinct address fields survive an email edit in either order. Identical display text merged the addresses. |
| c047dec8 | apps/mobile/test/links.test.ts | Re-escaped malformed IDs cannot open a Bot, chat or card. All 12 combinations opened a target. |
| ce29cb40 | packages/cloud-control-plane/test/config.test.ts | Fly memory must be a positive multiple of 256. Invalid sizes were accepted. |

## Server and connectors

| Fix | Test file | Property and observed pre-fix failure |
| --- | --- | --- |
| ce29cb40 | test/chat-follow-ups.test.ts | A review belongs to one owner, session, message and queue instance. An identical message under a second owner accepted the edit. |
| ce29cb40 | test/draft-send.test.ts | Stale Gmail and Slack revisions cannot save over later edits even if text returns to its original value. A stale save succeeded. |
| ce29cb40 | test/draft-send.test.ts | A stale discard must also preserve the latest draft. The original revision discarded a later edit. |
| ce29cb40 | test/inbox.test.ts | A retried message reaches the first eligible reader exactly once. The parent took a message a topic read first. |
| ce29cb40 | test/reminders.test.ts | Every three-check sequence preserves the snooze undo deadline across reopen. The first failed check reset it to zero. |
| ce29cb40 | test/reminders.test.ts | Retry time starts at failure. A read lasting 1 ms scheduled a retry 1 ms early. |
| ce29cb40 | test/github-mentions.test.ts | Match full logins before truncating excerpts. The 4,000-character boundary turned a longer login into a match. |
| ce29cb40 | test/service-pagination.test.ts | Stop at the first matching Slack user or channel. A page 1 hit triggered another read and a page 26 hit was missed. |
| ce29cb40 | test/service-pagination.test.ts | Reject the first repeated Slack cursor, including empty pages. Two identical tokens led to a third read. |
| ce29cb40 | test/service-pagination.test.ts | List all voice pages in order. The old limit cut off ElevenLabs page 11. |
| ce29cb40 | test/google-message.test.ts | Exclude MIME attachment subtrees at any tested depth and position. A text attachment displaced the message body. |
| ce29cb40 | test/vault-transfer.test.ts | All six orders of three restores retain the latest phone and timestamp. Order 132 kept an older value. |
| ce29cb40 | test/vault-transfer.test.ts | Preserve line endings in quoted CSV fields. All three header endings changed a multiline password. |
| 0f9a8733 | test/chat-follow-ups.test.ts | After cancellation, retry and reopening, only pending work is paused. Cancelling the last item left an empty queue paused. |
| 7879a581 | test/permissions.test.ts | Approval requirements survive connector prefixes and naming styles. An ordinary delete_item was allowed. |
| 3a5c9be8 | test/permissions.test.ts | Legacy grants must respect Auto-review while separate read and write denials persist. A granted read skipped review. |
| 08d8b376 | test/skill-access.test.ts | A late classification cannot broaden access to a skill. Two Bots regained access after all readers were removed. |
| b7dd9275 | test/google.test.ts | The saved Gmail default survives migration across file formats and account order. The first row won over the saved choice. |
| a4afd2b7 | test/db.test.ts | Repeated refusals of newer databases leave the main file byte-identical without migration backups. DELETE mode changed bytes on the first refusal. |
| a35bd979 | test/gmail-poll-stale.test.ts | A dropped Gmail GET retries once even after renewal. A reset ended the first attempt. |
| 25cb1c2f | test/gmail-poll-stale.test.ts | Exclude DNS errors, timeouts and writes from socket retries. A DNS failure caused a second attempt. |
| 204a4d98 | test/gmail-poll-stale.test.ts | A read renews at most once around the expiry threshold. At exactly 300 seconds remaining, a 401 caused two renewals. |
| cef00c4c | test/google-request-listeners.test.ts | Already cancelled reads must preserve the reason without sending a request. The caller got a connection-change error. |
| 9be5902f | test/cli-providers.test.ts | Retry a rejected Claude ID once with its listed alias. Three IDs failed without the retry. |
| 7a11119f | test/api-models.test.ts | Saved accounts use their own bearer header regardless of primary headers and order. The saved bearer was missing. |
| 90182dca | test/security-anthropic-redirect.test.ts | Refuse all five redirect statuses at the first loopback endpoint. The old client reached the second endpoint. |
| d470c7fe | test/step-reader.test.ts | A rollback cannot leave cached events when sequence numbers are reused. Even one turn left stale rows. |
| 853a406a | test/bot-computers.test.ts | Concurrent provisions download one image. Four requests triggered four downloads. |
| 5859cd91 | test/github-login.test.ts | Missing and blank GitHub client IDs must offer CLI and token setup. The fallback was absent. |
| befb7d29 | test/byo-boxes.test.ts | Both registry token field names work across clouds. A valid access_token was treated as a private image. |
| fb43978c | test/byo-boxes.test.ts | Blank registry tokens are retryable failures. Empty values produced a missing-image error. |
| c394abe5 | test/daemon.test.ts | Each failed startup releases Slack storage before the next attempt. The write-ahead log remained after the first port conflict. |
| 97b216b4 | test/draft-send.test.ts | Channel names, direct messages and channel IDs require review before delivery. The old card reached a stub connector and recorded sent without review. |

## Packaging and release scripts

| Fix | Test file | Property and observed pre-fix failure |
| --- | --- | --- |
| 52afe995 | scripts/box-entrypoint.test.mjs | Repeated Linux starts recover absent or empty settings and leave nonempty settings untouched. An empty file stayed empty. |
| a3223cb2 | scripts/lint/nightly.test.mjs | A failed comparison cannot claim a range since the last good nightly. The old page did so. |
| 3c49aabc | scripts/smoke-deb/verify-deb-install.test.mjs | Directory recognition is independent of leading dot and trailing slash. Both slashless variants failed. |

## Existing checks that also reproduced historical failures

These cases were already covered. The files may have other new tests.

| Fix | Test file | Observed pre-fix failure |
| --- | --- | --- |
| 0708359f | app/test/deferred-sends.test.mjs | A quoted reply was lost after a failed provider lookup. |
| ce29cb40 | app/test/deferred-sends.test.mjs | Refused deletion and reset dropped deferred sends in both provider completion orders. |
| ce29cb40 | app/test/sidebar-focus.test.mjs | In compact mode a hidden heading blocked arrow navigation. |
| ce29cb40 | apps/mobile/test/drafts.test.ts | Editing a failed reply lost its target. |
| ce29cb40 | apps/mobile/test/drafts.test.ts | Retrying a message cleared independent matching text with a missing or different draft ID. |
| ce29cb40 | test/service-pagination.test.ts | Missing and repeated tokens left incomplete voice lists undetected. |
| 1342f905 | app/test/voice-call.test.mjs | Five acknowledgements interrupted work, taking the sent count from one to six. |
| 33c7f1a0 | app/test/marketplace.test.mjs | Connected status replaced a catalog description with a tool count. |
| 18e66ca6 | test/connectors.test.ts | The Vercel preset still required a token and exposed CLI setup. |
| 2288f21d | test/notifications.test.ts | A numeric routine ID was cached, skipping a required source read. |
| 0a149618 | test/security-findings.test.ts | Five providers accepted remote HTTP addresses. |
| 25378815 | test/gmail-poll-stale.test.ts | Pausing, editing or removing a routine mid-read still allowed additional reads. |
| 57f9dc7c | test/gmail-poll-stale.test.ts | A restored grant at minute one or two left the poll idle. |
| 57f9dc7c | test/gmail-poll-stale.test.ts | A rejected grant failed to surface a reconnect warning. |
| 3e7d014d | test/byo-boxes.test.ts | A busy registry was reported as a missing image on both cloud providers. |
| befb7d29 | test/byo-boxes.test.ts | A sign-in response without a token was also reported as a missing image. |
| 85790886 | apps/mobile/test/client.test.ts | A second health check accepted a different simulated relay. |
| 72684607 | app/test/bot-design.test.mjs | The parser accepted an ambiguous three-backtick proposal with a nested code block. |
| 0ac035ca | tools/visual/saving.mjs | An in-place edit to a supplied bot or library entry saved the old name in both cases. |
| 354d16bd | e2e/rooms.spec.ts | When a reply arrived during a downward scroll, the new message stayed outside the viewport. |

## Regressions simulated in an isolated copy

These checks failed after changing one behavior in current code. They are
separate from parent-module replays because the APIs or fixtures changed.

| Fix | Test file | Change and observed failure |
| --- | --- | --- |
| da189683 | test/permissions.test.ts | Matching by prefix made blocking notes also block notes-2. |
| 65b16af8 | test/subagents.test.ts | Marking only running workers forgotten left a deleted Bot's question visible for both settlements. |
| 63e91b59 | test/queue-lifecycle.test.ts | Removing queue retirement let roster removal and reset proceed with queued work. |
| b55cceaa | app/test/rooms.test.mjs | Using a plain approval decision sent no form answer to the shell. |
| 7754df5c | app/test/bot-templates.test.mjs | Restoring only the old site constant sent template installs to the retired catalog. |
| 7f5cf5ae | src-tauri/tests/follow.rs | Signalling a general change when one run ended postponed the scheduled refresh. |
| ec2dc299 | src-tauri/src/agentd.rs | Resetting the delay after every crash held all nine waits at one second. |
| cf4bacf5 | e2e/google.spec.ts | Removing the pending check enabled account removal in Docs during a Drive reconnection. |
| 1a139a7c | test/byo-boxes.test.ts | Keeping the Docker defaults unchanged left procfs paths in the generated settings. The test varies their position and checks that unrelated paths survive. |

## Additional checks for 18 fix commits

The rows below map commits to evidence. They are separate from the behavior
counts above. The two Windows commits have the same patch ID. The two token
changes address one iOS prompt. Each pair shares a regression check.

| Fix | Test file | Evidence and scope |
| --- | --- | --- |
| 86f758f5 | src-tauri/tests/boxes.rs | The client preserves absent, null, short and full fingerprints. Restoring the old command signature produced Rust E0308 because it required a unit result. |
| 2c80eb4d | src-tauri/tests/commands.rs | The existing manifest check found both get_permissions and set_permissions missing in the parent build list. |
| 2c80eb4d | src-tauri/tests/capabilities.rs | Tauri's mock runtime accepts both commands in the main window and refuses both in the two chat windows. |
| 6038a30b | scripts/build-inputs.test.mjs | Every Node script in the build lifecycle must be allowed into the Docker context and copied before the build. The parent omitted package-gmail.mjs from both lists. |
| 8a2bdc8c | scripts/build-inputs.test.mjs | Only a compatible engine range lets npm run the install hook. Offline installs with the real range accepted Node 22 and 24 before the fix. Only 24 passed afterward. |
| 7fc6c767 | test/rooms.test.ts | Compare both busy Bots' histories with the user posts in room order. Restoring the old comparison passed with zero early replies and failed with each of one through four. |
| 5c305891 | test/home-gateway.test.ts | Cherry-pick of 7fc6c767, including the room check. The gateway applies the same account rules to a local daemon on every platform and a managed daemon on Linux. Both modes passed on Linux. |
| f2a264a7 | e2e/chat-layout.spec.ts | TypeScript reported TS2339 for the old Skydocked binding and TS2304 for Orbit. Chromium preserves the edit across a live reply and reload at both ends, inside a word and over an emoji. |
| 60e22c4e | e2e/gmail.spec.ts | No Gmail account action belongs to the Tailscale account selector. The old selector matched Connect Gmail. |
| 1124efaa | e2e/gmail.spec.ts | Axe checks Connect, Make default and Remove for WCAG AA contrast. Connect measured 1.13 to 1 in the parent catalog, below the required 4.5 to 1. |
| 75999508 | tools/visual/saving.mjs | The read and write switches stay absent on each opening of Permissions while a saved rule persists. The parent exposed the read switch. |
| 75999508 | apps/mobile/test/live/daemon.test.ts | Every successful memory write must return an ID that reads back with the original text. A simulated acknowledgement without a write failed this check. |
| 8b84b1c4 | apps/mobile/test/screens.test.tsx | Decorative symbols are hidden from accessibility at each size. The parent omitted the flag. |
| 55e8f627 | apps/mobile/test/screens.test.tsx | The original token field used secure entry. The first fix changed its content type but left secure entry enabled. |
| 83eb2b49 | apps/mobile/test/screens.test.tsx | Both earlier fields failed the ordinary input check. The current field masks on blur, restores on focus and ignores delayed edits containing mask characters. |
| 42dee040 | apps/mobile/test/screens.test.tsx | Sessions sort newest first without modifying the response. The parent called toSorted on an array without that method. |
| 01be20de | apps/mobile/test/screens.test.tsx | With no initial navigation event, Chats loads once per transition into focus. The parent made zero requests on first focus. |
| a2077b24 | apps/mobile/test/screens.test.tsx | The keyboard-adjusted scroller and its header stay under the top safe area in every refresh state. The parent put the scroller directly under Sky. |
| 9c75f5b2 | test/sandbox.test.ts | The parent sandboxOptions omitted network isolation by default. The test varies network and proxy settings. Both modes request identical limits. A real Linux systemd scope also confirmed the default limits. |
| f0c003d6 | src-tauri/src/agentd.rs | Synthetic Linux socket rows vary owner, state, port and order. Simulating a missing owner comparison accepted a mixed-owner pair. |

For the mobile replays, replace one component or use-resource.ts at a time.
The renderer runs React with stand-ins for native views and navigation.
It checks props and state transitions. VoiceOver speech, on-screen keyboard
movement and password prompts still require iOS. The Windows timing
interleavings ran on Linux. Socket ownership used synthetic data.

The Gmail replays use the parent app and its matching navigation steps.
The old manifest check reads the parent's commands, build list and window
grants together. The Docker test follows the repository's explicit allowlist
and single-line COPY instructions. A separate offline BuildKit check tried
to copy the Gmail script using each ignore file and reproduced the omission.
The Node comparison used a temporary package with the repository's engines
and npm settings, without running native builds.

## Newly discovered regression

The desktop editor kept the selected Bot ID in `𠀀@Pip` even though the
room parser treats the preceding letter as part of a word. It examined one
UTF-16 unit at each edge. The editor now checks the adjacent Unicode code
point on each side. The draft test checks both edges with letters, digits
and underscores, including supplementary characters.

## Verification

The properties enumerate finite domains in a fixed order. Run on Node 24 with
the dependencies for each package installed. The browser tests use the
Playwright Chromium headless shell. CI runs the room specs in the scheduled
Browser specs workflow. The Hetzner script check needs Linux, Bash and jq.

```sh
npm test
npm run test:unit --prefix app
npm test --prefix apps/mobile
npm run build
npm run test:live --prefix apps/mobile
npm test --prefix packages/cloud-control-plane
npm run lint:rules
node --test scripts/*.test.mjs scripts/smoke-deb/*.test.mjs
npm run build --prefix app
npm run test:saving --prefix app -- 'Boxes keeps' 'supplied to the inspector' 'Permissions keeps'
npm test --prefix e2e -- rooms.spec.ts gmail.spec.ts google.spec.ts chat-layout.spec.ts
node_modules/.bin/tsc --ignoreConfig --noEmit --skipLibCheck --moduleResolution bundler --module esnext --target es2022 e2e/chat-layout.spec.ts e2e/gmail.spec.ts
cargo test --locked --manifest-path src-tauri/Cargo.toml --test windows --test follow --test boxes --test draft_cards --test commands --test capabilities --lib
```

For a historical replay, extract the relevant source from the first parent
with `git archive <fix>^ <paths>` in an isolated checkout of the baseline.
Keep the new tests and current dependencies. Select the named behavior in
the test file. Use the original imports where transfer constants moved,
call the old parseWhen directly for zero intervals and adapt the old
single-editor factory for draft tests. For registry tests keep the current
BoxSource export. The Slack review test uses the parent's draft fixture
and a stub delivery function. The Debian fixture uses the old package
name. The native viewer replay imports the historical window module only.
For the room scroll replay, use the entire pre-fix app. For the inspector,
Boxes and room Find replays, replace only `inspect.ts`, `BoxesPage.tsx` and
`use-matches.ts`, respectively. Rebuild before running the saving checks.
A missing export, unrelated setup error or timeout does not count as evidence.

These tests use local data, stub providers, loopback services and real SQLite.
Reopening a queue over a shared connection simulates reconstruction of that
object. It does not test a process crash. The newer-schema test covers the
main database bytes and absence of a migration backup. SQLite can create
sidecar files.

## Scope of the history scan

The baseline has 663 reachable commits, including 487 non-merges. Commit
subjects and added test titles are leads. They can describe features,
duplicate changes or several distinct repairs. PR #364 reports 205 findings,
178 focused fixes and 27 partial checks without an itemized list. It is
not possible to match each of those findings to a property from that count.

All 47 non-merge commits whose subjects begin with “fix” have evidence
for at least one named behavior. The ledger covers 75 distinct commits in
total. A commit can contain additional changes outside the tested behavior.

Additional limits include native alert delivery, interrupted transfers,
live provisioning, relay transport, hosted services and branch-only work.
Earlier Google sharing behavior was superseded in `697ce4e9`. Historical
expectations for removed behavior should be checked against the current
contract before becoming tests.

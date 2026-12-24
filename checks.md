# Check output for feat/collapsible-left-sidebar at 37ac90a

```
build exit 0
app-build exit 0
app-typecheck exit 0
typecheck exit 0
lint-rules exit 0
lint exit 0
app-node exit 0
test exit 0
live exit 0
interact exit 0
saving exit 0

npm test
 Test Files  25 passed (25)
      Tests  783 passed | 2 skipped (785)

npm run lint:rules
ℹ tests 190
ℹ pass 190
ℹ fail 0

app: node --test test/*.test.mjs
ℹ tests 139
ℹ pass 139
ℹ fail 0

tools/visual/interact.mjs
64 of 64 checks passed

tools/visual/saving.mjs
149 of 149 checks passed

npm run verify:live
vite v8.4.5 building client environment for production...
transforming...
✓ 171 modules transformed.
rendering chunks...
[plugin vite:singlefile] 
[plugin vite:singlefile] Inlining: index-Cgcjn0Xy.js
[plugin vite:singlefile] Inlining: style-CB2IEQVr.css
computing gzip size...
dist/index.html  1,752.36 kB │ gzip: 747.60 kB
✓ built in 1.96s
PASS sessions
  ok   agentd starts with the fake provider (5002 ms)
  ok   health answers with the token, and is refused without it (181 ms)
  ok   agentctl new creates a session (1928 ms)
  ok   agentctl send runs a turn to its end (3442 ms)
  ok   agentctl watch prints a new turn, for one session and for all (14149 ms)
  ok   the session is still there after a restart (11791 ms)
  ok   agentd shuts down and logged no error (906 ms)
PASS approvals
  ok   agentd starts with the fake provider (4508 ms)
  ok   writing a file waits for approval (2322 ms)
  ok   agentctl approve lets the call run (10543 ms)
  ok   agentctl deny keeps the call from running (10115 ms)
  ok   agentd shuts down and logged no error (1562 ms)
PASS stop
  ok   agentd starts with the fake provider (7138 ms)
  ok   stop ends a running tool call (9761 ms)
  ok   the session answers the next message (2818 ms)
  ok   stop cancels a call that waits for approval (9369 ms)
  ok   stop with no running turn changes nothing (278 ms)
  ok   agentd shuts down and logged no error (2728 ms)
PASS memory
  ok   agentd starts with the fake provider (7398 ms)
  ok   a fact is saved after approval (14718 ms)
  ok   another session recalls the fact (6460 ms)
  ok   agentctl adds a fact once and finds it (4514 ms)
  ok   agentctl memory remove deletes the facts (4518 ms)
  ok   agentd shuts down and logged no error (377 ms)
PASS skills
  ok   agentd starts with the fake provider (5527 ms)
  ok   agentctl skill save stores a skill in its own folder (6024 ms)
  ok   a new session knows the skill, and reads it without asking (11253 ms)
  ok   the assistant saves a skill only after approval (10640 ms)
  ok   the assistant deletes a skill only after approval (5629 ms)
  ok   agentctl skill remove deletes the skill (1736 ms)
  ok   agentd shuts down and logged no error (324 ms)
PASS cron
  ok   agentd starts with the fake provider (6803 ms)
  ok   agentctl cron add schedules a job (6065 ms)
  ok   the job runs in a session of its own (6680 ms)
  ok   agentctl cron remove deletes the job (5684 ms)
  ok   agentd shuts down and logged no error (3474 ms)
PASS routines
  ok   agentd starts with the fake provider (6405 ms)
  ok   a routine is created on an interval (166 ms)
  ok   Run now waits for approval before it writes (462 ms)
  ok   the waiting run survives a restart, and denying it writes nothing (17610 ms)
  ok   an approved run writes the file (6368 ms)
  ok   a stopped run stays stopped (1422 ms)
  ok   a cron schedule starts runs, and pausing ends them (4438 ms)
  ok   a deleted routine is gone (418 ms)
  ok   agentd shuts down and logged no error (1354 ms)
PASS app
  ok   the built page shows the sidebar, a conversation and the composer (1932 ms)
  ok   a new Bot is created and asks its first question (4841 ms)
  ok   an approval card can be allowed (7198 ms)
  ok   stop ends a running task (5502 ms)
  ok   the page reported no error (0 ms)
PASS routines-app
  ok   the Routines window lists the Bot's routines (2919 ms)
  ok   a routine is created (1171 ms)
  ok   it is edited (1131 ms)
  ok   it pauses and resumes (1817 ms)
  ok   Run now works until it needs approval, and allowing finishes the run (8605 ms)
  ok   denying leaves the step out and finishes the run (5503 ms)
  ok   Stop ends a run at once, and its approval can no longer be given (4242 ms)
  ok   the history shows every run and survives a reload (3094 ms)
  ok   deleting it removes it from the list (1468 ms)
  ok   the page reported no error (0 ms)
PASS connectors
  ok   agentd starts with the fake provider (9486 ms)
  ok   Settings lists the built-in connectors (2294 ms)
  ok   a program on this computer connects and shows its tools (9738 ms)
  ok   a server at a web address connects with a token that no answer repeats (6176 ms)
  ok   a tool that only reads asks first, until its switch says otherwise (8606 ms)
  ok   a tool that writes has no such switch, and waits for approval (4439 ms)
  ok   a connector that is turned off lends no tools (2246 ms)
  ok   disconnect deletes the connector and its token (1317 ms)
  ok   the page reported no error (0 ms)
  ok   agentd shuts down and logged no error (365 ms)
10 of 10 flows passed. Artifacts: artifacts/verify-live/

e2e: npx playwright test
10 passed
```

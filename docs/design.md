# Design

This page explains why the daemon works the way it does, and where its protection ends.

## The event log is the state

Each session is a list of events in SQLite. Triggers stop any update or delete of an event.
The daemon keeps no other session state. It reads the events, works out the next step, does it, and appends the result.
After a restart it does the same thing, so a restart is not a special case.
`src/session.ts` has the pure functions that turn events into the next step. `src/engine.ts` carries the steps out.

## A write never runs twice

The daemon writes `tool_started` to disk before a tool runs, and `tool_result` after it ends.
A crash can leave a call that started and has no result. What happens next depends on the tool:

- A tool that needs approval is not run again. The daemon records the call as `interrupted`, and tells the model to check the current state.
- A safe tool is run again, because it only reads. This includes MCP tools listed in `safeTools`, so list only tools that are safe to repeat.
  If you take a tool off that list, a call that has not run yet returns an error, and the model has to ask again.

The daemon cannot know whether an interrupted call took effect. It reports that instead of guessing.

A remote MCP server can end its session at any time. The daemon reads the tool list again just before an approved call, so it finds a lost session before it sends the call.
If the server answers the approved call itself with a 404, the daemon returns the error and does not send the call again.
A call can also wait for a new access token before the daemon sends it. If you stop the turn or the call times out during that wait, the daemon never sends the call.
The daemon also does not follow a redirect from a remote server when it sends a request. It shows the new address, so that you can add the server again with it.

A turn that waits for approval still waits after a restart. A decision counts once, and a second, different decision gets an error.

## Approval happens outside the conversation

The engine gathers the tool, arguments, run origin and secret use. The pure `decide` function in `src/permissions.ts` applies the [permission order](../SECURITY.md#approvals). Chat tasks and their workers inherit the chat network policy. A restricted routine still checks the exact Google read it was set up to perform.

When a decision needs a model, the daemon records `review_started` and checks the proposed calls concurrently. Each action gets one request covering rules and risk. The reviewer receives up to four recent user messages. Worker instructions and messages from other bots do not count as user requests. The reviewer has no tools. It returns a rule match, a risk decision and a reason code. The app shows a short sentence selected by the daemon. No model-written explanation appears on a card.

The review key covers the settings, action, origin flags and tool access. The engine checks the key again when it admits the call, starts the tool and sends a connector request. A stale answer cannot authorize a call. The approval history distinguishes a rule decision from a user response by the preceding `waiting_approval` event.

## Secrets stay out of the log and the model

The engine rejects saved secret references in model-selected tool arguments. A skill can store a reference literally, and any tool call the skill suggests goes through the same check.
Before the daemon stores or sends text, it replaces each secret with its name. It also looks for the JSON, URL, base64, and hex forms.
It finds base64 and hex even when a program wraps them over several lines. In a secret with several lines, it looks for each line of 8 or more characters.
The daemon's own token, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` are replaced too.

Claude signs its thinking blocks, and the API rejects a block that has changed. If a reply contains a secret, the daemon leaves the thinking out.

The memory refuses a fact that looks like a password, a key, a token, or a card number. The model gets an error, and you are not asked.
This check looks for known patterns, so it can miss a secret. If you typed the secret in a chat, it is still in the log of that session.

If you add a secret after its value was already stored, the daemon hides it whenever it reads the log, the memory, or the jobs.
The old text stays in the database file. To remove it, stop the daemon and delete the database, which also deletes your sessions, memory, and jobs.

Four cases get through:

- A command that changes a secret in another way, such as reversing it or printing half of it.
- A secret that is split between stdout and stderr.
- A secret that an MCP server writes to its error output in parts, with a pause of 200 ms or more between them.
- A credential from `ant auth login`, because the daemon does not read it.

### The Vault

`src/vault/` keeps every entry in one encrypted file, and only its key in the keychain. An import of 1,000 logins is then one write that happens or does not, and the keychain is asked once. Entries in the keychain itself would each need a call to `secret-tool`, which also refuses values over 8,191 bytes.

A user can request a 2FA code or a fixed provider key test in Settings. An approved browser sign-in uses a separate Website Login. A turn first waits until the daemon can read the Vault for redaction, even with [Vault access paused](vault-parity.md).
Redaction replaces a value wherever it appears, also in the names inside saved events. A value such as `completed` would damage them, so the daemon excludes common words and short values from global redaction.

Network commands in chat go to the reviewer by default. A scheduled network command asks the user.

## What the workspace protects

The file tools cannot leave the workspace. They resolve symbolic links first and then check the real path.
On Linux and Windows they then open each folder from inside the one before it, so a program that swaps a folder for a link cannot redirect them. On other systems that gap remains.
On Windows, `orbit-storage.exe` does this, because Node cannot open a file relative to a folder. Node opens a file to read it, and then compares its identity with the file that the helper finds.

`run_command` runs each program inside bubblewrap, a small Linux tool that gives a program its own view of the system. The program sees:

- The workspace, which it can change.
- The system programs in `/usr`, and the settings in `/etc` that programs commonly need. Both are read-only.
- An empty `/tmp`, which is deleted when the command ends.
- Its own processes, and no others.

Your other files, the daemon's token, and its database do not exist inside.
Bubblewrap uses the same kernel features that containers use. It needs no image, no background service, and no root access.
If bubblewrap cannot start, the daemon logs the reason and does not offer `run_command`. The other tools still work.

### On Windows

`orbit-storage.exe` starts each program in an AppContainer. That is the sandbox of the apps from the Microsoft Store, and it needs no administrator. Windows refuses such a program every file, registry key, pipe, and process that does not name the container.

- The workspace names a capability that only the commands of this home get. The first start writes it to every file in the workspace. That took 3 seconds for 20,000 files.
- Each command has a container and device names of its own, so only this command sees the workspace as `W:`. A real path would not do: Git and Node look at every parent folder, and a container cannot open `C:\` or `C:\Users`.
- Windows does not pass these names on to the programs that a program starts. The helper is therefore the debugger of them all. It hears of each program before that runs its first instruction, and gives it the names then. A program can see that it has a debugger. One that throws thousands of exceptions runs several times slower, and a stack overflow can end with another exit code.
- The command has a window station and a desktop of its own. On yours, it could take a picture of the screen.
- A job object ends every process with the command, and limits them to half of the memory and 1,024 processes.
- A command with network access reaches the internet and the local network, but no service on this computer. Windows keeps containers away from it.

A logon session of its own, as `runas /netonly` makes one, would pass the names on without a debugger. It is not an option. Windows then encrypts what other programs of the user save with the password of that session, and nobody can read it again.

A program can read the registry settings of the user. Taking the user out of the token hides them, but then PowerShell does not start, and Node cannot talk to the programs it starts.
Programs that need the shell of Git for Windows, such as Git hooks, do not start in a container. `cmd.exe` cannot start a program by its full path there, because it looks at `C:\` first.
Windows Server 2025 and older versions refuse `NUL` to a container. There the command gets a file in its `TEMP` folder as `NUL`.

Some things stay open:

- On Linux, `run_command_with_network` can reach services on this computer. `run_command` stays offline.
- An MCP server runs as your user, with access to all your files. Bubblewrap does not cover it.
- An MCP server from `mcpServers` starts in the workspace. A file that a command leaves there, such as `.npmrc`, can change how that server starts next time. A connector starts in the home of the daemon instead, where commands cannot write.
- A bug in the Linux kernel could let a program out.

Read a command before you approve it. `agentctl` prints control characters as codes, so they cannot hide part of a command.

## Commands leave nothing behind

When a command ends or runs out of time, the daemon kills its bubblewrap process. The kernel then ends everything the command started.
The same happens when the daemon itself is killed.

The daemon also marks the environment of every command and MCP server. It kills every process that has the mark when it stops, and again at startup. MCP servers depend on this, because they run outside bubblewrap.
The mark needs `/proc`, so it works only on Linux. A server process that clears its environment can survive.

## One browser for every Bot

All Bots share one Chromium, and each Bot has its own browser context in it. A context is what a private window is: its own cookies, storage, and cache. One Chromium for each Bot would separate them more strongly, but four Bots then need 50 to 70 percent more memory.
A chat without a Bot has a context of its own.

- Chromium starts with the first page, and stops when the last page has not been used for `browser.idleMs`. Until then it costs nothing.
- The daemon talks to Chromium through a pipe. There is no debugging port that another program could use. Chromium ends when the pipe closes, so it also ends when the daemon is killed.
- The cookies of a site stay in memory. The profile folder is emptied when Chromium stops, and again when the daemon starts.
- All traffic goes through a small proxy in the daemon. It looks up each name, and connects only to a public address. Checking the address in the tool alone would miss redirects and what a page loads by itself.
- The model reads the accessibility tree as text. It is smaller than a picture, works with every model, and gives each control the label that you see when you are asked. The model can ask for a picture when the text is not enough.
- You see the page in Skydocked as pictures that Chromium sends when the page changes. Chromium has no window, so nothing is drawn while nobody watches. It sends at most ten pictures a second.
- You and the Bot use the same page. The daemon does one action at a time on it, so a click of yours never lands in the middle of one of the Bot. Each action of yours names the document that you saw, and does nothing when the page has moved on. Your own actions need no approval.
- A login that you save for a site is in the keyring of the desktop, or in an encrypted file when there is no keyring. The daemon types it into the page itself, and the model names only the fields. Auto-review checks the request and destination. The login works only on its saved site.
- A page that does not answer in 45 seconds is closed, so it cannot hold up a turn.

## Memory and summaries

Every session gets the saved facts in its system prompt, grouped by category. The prompt says that they are data, not instructions.
Before each message, the daemon compares the facts with the ones that the session saw last. If they changed, it stores the new list in the log and sends it in place of the old one.
A deleted fact therefore leaves the system prompt with your next message. Earlier messages of the session can still mention it.

The daemon refuses a new fact when the memory would go over `memoryTokenBudget`. If you lower the budget later, the prompt leaves out the oldest facts and says how many. `memory_recall` still finds them.
A search ranks facts by the number of words found, then the whole phrase, then a match in the subject, then the newest change. It uses no model, so the same search always gives the same order.

Two facts are the same if their text, subject and situation differ only in capitals, spaces, or the punctuation at the end. The daemon keeps one of them and adds the new source to it. A private copy of a shared fact stays a row of its own, so it changes nothing for the other Bots.

Each source keeps its own kind and dates, and a fact holds as long as its strongest sources do. A web page that repeats what the user said therefore neither extends nor ends it. `memory_relations` records that a fact replaced another or disagrees with it, and which source decided that. Nothing overwrites a fact. `src/memories/view.ts` works out what counts now each time it reads, so Undo takes away only what that source added.

### Facts that Bots share

A fact belongs to one Bot or to all of them. With `share`, `memory_write` offers a fact to every Bot. The daemon decides in three steps, and any doubt keeps the fact with its Bot:

1. The Bot names the words the fact comes from, and the daemon looks for exactly those words. What the user said must be in a message of the user. Text from a web page or a file must be in what a tool read in that chat. The kind of a source follows from the tool, not from what the Bot says. The same words in an email count as the email, and so does a file that an email or a connected app names. Mail and chat sites in the browser count as messages too. A file that a Bot wrote is no source.
2. One check without tools sorts the fact alone into health, money, legal or none, so no page can talk it out of asking. Another check sees the source and the messages of the user, also older ones that ask for privacy. It decides whether the source supports the fact and the rules allow sharing it.
3. An ordinary fact is shared, and the chat shows one line with **Undo**. A health, money or legal fact shows a card first, in every permission mode, unless the user told the Bot to share it. After a no, the fact stays with the Bot, which does not ask about it again. A worker, and a Bot that gets a message from another one, also follow the requests for privacy in the chat that started them.

Your own rules in **Permissions** come first. A routine shows a card, because nobody watches it. A chat without a Bot has no memory of its own, so what it saves passes the same check.
What was said in a voice call is deleted after the call. A fact from a call therefore keeps a link to the call and none of its words.

A web page can never say who the user is, what they like or how Bots work. A file can never tell Bots how to work.

### Facts that disagree

One set of rules settles this when a fact is saved. A check without tools compares the new fact with at most eight similar ones, and it does not run when nothing is similar. The rules in `src/memories/settle.ts` then pick:

- The words of the user beat a file, a web page and a guess. Between two statements of the user, the later one wins, by the day they said it and not by the day it was saved.
- Between two outside sources, the official one wins, then the newer one.
- When a page or a file contradicts the user about the outside world, both stay and are marked.
- A temporary fact wins until its last day. Then the earlier one counts again. If the user says something else before that day, the newest statement wins and the temporary fact ends early.
- If the check fails or is unsure, both stay.

A replaced fact becomes history. No Bot reads it, and **Settings > Memory** shows what replaced it. Going back to an earlier fact adds a new row, so the history stays true. Deleting a fact deletes its history and its sources. The original chat stays.
Two Bots can save at the same moment. The save checks in its own transaction that no fact changed since the comparison, and compares again if one did.
A private fact counts only in its own Bot. There it stands in for a shared fact that it contradicts, and it changes nothing for the others. A newer shared statement about the same thing also replaces it there.
If you delete a shared fact, the private copies of your own Bots go too. A Bot that another person can use keeps the fact that it saved itself.
An outside fact that changes often, such as opening hours, stops counting after 30 days, unless its source gives a better date. The daemon does not look it up again by itself.

### Reading the original chat

`memory_look_up` answers one question about a fact that the Bot can see. It returns at most three sentences of the user, word for word, and one or two sentences of context, about 60 tokens in all. A second check withholds the answer or the context if it is about health, money or a legal matter. The tool reads only messages of the user, never tool results or other chats. A Bot cannot share what it learns this way as a new fact, because the daemon accepts no source from this tool.

### Bots that another person can use

This feature does not exist yet, but its rule does. `src/memories/access.ts` is the only place that decides who reads a fact, a replaced fact or a source, and it takes whether another person can use the Bot. That is always no today, and tests cover yes.

- Such a Bot shares nothing with your private Bots, and they share nothing with it: no facts, history, sources, lookups or comparisons. Your permission to share between your own Bots does not count here.
- A private Bot that you share keeps the facts it saved itself, and stops reading the rest.
- Before the feature ships, sharing a Bot must first show you everything that it remembers, including history, and let you remove facts. The other person could learn them.

The database stores its version in `user_version`. At startup, the daemon applies the missing changes in one transaction, so a crash or an error leaves the old version whole. It refuses a database from a newer version, and leaves the database and its write-ahead log as they are.
Before it changes a database that has tables, the daemon writes a copy of the old version next to it, and does not upgrade without that copy. If saving the upgrade fails and the daemon cannot tell which version is on the disk, the error names the copy. It keeps the three newest copies. An upgrade that was cut off can leave a fourth until the next one, and a copy that the daemon cannot delete stays. A copy still contains facts and conversations that you delete later.
If another program has locked the database, the daemon waits up to five seconds for each lock. It answers no other request during that time, so the limit is lower than the ten seconds that Skydocked waits for an answer.

A tool or MCP server that you add reaches an open session at its next summary. A session from before `memory_write` therefore keeps `remember` until then, and `remember` still works. If `run_command` or a whole MCP server is gone, the session writes a summary before its next message and offers the current tools. If a server only renames or removes one of its tools, an open session offers the old tool until its next summary, and a call to it fails. It does not edit the old tool list, because Claude ties its thinking blocks to the tools it was offered.

When a conversation reaches `compactAtTokens`, the next turn starts with a summary of it. The events stay in the log.
The daemon summarizes only between turns, so one very long turn can still outgrow the model's context and fail.
When the API rejects a request with status 400 or 413, the daemon records `request_rejected`, and the next turn starts with a summary.
If the conversation is too long even to summarize, the daemon sends a shortened transcript instead.
The transcript keeps the first entry and the newest ones, and cuts the end of a long entry. If the API rejects that too, the daemon tries again with a quarter of the size, down to about 2,000 bytes by default.

## Skills are guidance, not rules

A skill is a Markdown file in the home, outside the workspace, so file tools and commands cannot change it.
The reviewer checks `skill_save` and `skill_delete` by default.

The system prompt has the name and the description of each skill, after the rules, and says that a skill cannot change them.
Skill text can influence a proposal. Only the daemon can apply the reviewer’s decision.

The daemon opens only files inside the folder of the skill, and it follows no symbolic link in `skills/`.
It replaces the value of a secret with its placeholder before it stores or shows a skill.

### Skills from the providers

Each CLI provider has a `skills` field in `CliTool`, which lists the skills installed for its program. `PulledSkillStore` calls all of them at startup and on a refresh, and `AvailableSkills` puts the ones that a Bot may use after the saved ones.

Every Bot can use these skills without an approval, including the ones that you install or update later. The rule is in the daemon, so the app, `agentctl` and Skydocked Home agree. `SkillAccess` saves only what you change: a switch and a list of Bots, for a category or for one skill. The choice belongs to the slug and not to a version, so a skill that you turned off stays off when it is updated or installed again.
The daemon reads the skills into memory and makes no copy on the disk, so a skill that you uninstall is gone at the next look.

If two providers have different skills with the same slug, the first provider in the order Claude Code, Codex, Grok, OpenCode wins. The dates of the files and the speed of the disk do not matter, so the same copy wins after a refresh, a restart or an edit. Settings names the providers whose version is not used.

A model files each new skill in a category and writes a summary of a few words. It gets the names and the descriptions, without secrets, and no tools. Its answer can only choose one of the three categories and a text of up to 80 characters. One request has up to 60 skills, so the description of one skill can affect the category or summary of another. A skill without an answer is in Other, and works in the meantime. If you turn Other off while a skill waits there, it stays there, because it would come back on in another category.

The prompt has up to 8,000 bytes for the list of skills. When the descriptions do not fit, the list has the summaries, and names only for what is left. Bots hardly ever called `skill_list` to find a skill that the list left out.

The first message after a start waits until the daemon has read the skills. Without that wait, the first message has no skills, and the second one sends the prompt again.

#### Who can write to those folders

Whoever can write to a skill folder can give instructions to all your Bots. You chose this when you installed the skill, but others can write there too:

- **You, and each program that you run.** An installer such as `npx skills add` writes there, and a skill that is a link into a Git checkout changes with each pull.
- **An MCP server.** It runs as your user, outside the sandbox. Auto-review checks connected app calls, including reads. Run everything skips risk review. Both modes enforce blocks and Ask first.
- **A Bot, through a link.** File tools and commands cannot write to `~/.claude/skills` or the other folders without asking. If a skill folder is a link into the workspace of the Bots, a Bot can edit that skill with `write_file`, often without a question.

The new text reaches the Bots at the next refresh, which is also when you open Settings, Skills, or start the daemon. No Bot has a tool for a refresh. After that, each prompt has the name and the description or the summary, and `skill_load` gives the whole text to a Bot that asks for it.

A skill still gives no rights. It cannot approve a call, change a rule or read a secret. A run that a Slack event starts does not get the names of these skills, because its reply can go to a channel without a question.

To keep this risk small, do not link a skill into the workspace, and do not give an MCP server write access to a folder with skills. Settings, Skills shows the text and the folder of every skill, and turns one off for all your Bots.

## Scheduled jobs

Each job stores its next run time. The run, the new session, and the next time are written in one transaction, and a unique index allows one run for each time slot.
If the daemon was off for several slots, it runs only the latest one.

## Teammates, rooms and background workers

The code is in `src/multi-agent/`. The engine knows it only through the hooks in `TurnHooks`.

The desktop app owns the Bots, so it sends `agentd` the list of them whenever one changes. `agentd` keeps that list, and can start a Bot while the app is closed.

### One inbox

Four things can reach a session without the user: a message from a teammate, a message in a room, the end of a background worker, and new instructions for a worker.
Each is a row in `agent_inbox`. A row that wakes a session becomes a turn, and the id of the row is the id of that turn. The event log takes a turn id once, so neither a retry nor a crash can start it twice.
A row that does not wake joins the context of the next turn, in the transaction that starts that turn.
Each row also has a key made from its cause, such as the id of the tool call. A tool call that runs again after a crash finds its key and adds nothing.

`reconcile` compares the event log with the tables and does what is missing. It runs after each event, once a second, and at the start.

### Who a turn is from

The model reads in the context of the turn that a teammate or a worker wrote it, and that it cannot approve a call or change the rules. The approvals of a tool stay the same for every turn.

### Rooms

A room has one timeline, and each Bot in it has sessions of its own for that room. Its private chat and the room do not mix. Its memory is the same in both.

Choose **Who replies** on desktop or mobile. New rooms and existing rooms without a saved speaker start in **Auto**. Existing speakers stay selected. Changing the mode affects future messages. In any mode, a message that names Bots with `@Name` or `@id` goes directly to those Bots for that message alone.

- **Auto** [chooses responders](#choosing-responders) based on the request, recent messages and the Bots’ roles. A room with one remaining Bot goes straight to that Bot.
- **Everyone** sends the request to every Bot. Each reply shows as soon as it is ready.
- **Speaker** asks one Bot to [combine the other Bots’ replies](#one-bot-replies-for-the-room).

The same rules apply across modes.

- Send the next message without waiting. A Bot that is still busy takes it in another session for the same room, up to three at once. A fourth message waits. Each session keeps its own place in the timeline, so it catches up before it answers, and it is told which messages the Bot answers elsewhere.
- Rooms have no limit on model calls at the same time, unlike a private chat. In a test with 5 Bots, 3 overlapping messages and a model that takes 400 ms, a shared limit of 3 calls made the last answer four times as slow.
- The desktop room quotes the original request above each reply. Stop beside a Bot cancels its current turn. Stop all also clears queued work and stops the room’s workers.
- If a send is unconfirmed, Retry uses the same message id so the room accepts it only once. Pending sends stay in the app window until dismissed or confirmed.
- A question or a message draft of a Bot shows in the room until the user settles it. The turn that carries the answer stays in the chain of the turn that asked, and its reply goes to the room.
- A message of a Bot that names nobody goes to nobody, so the exchange ends.

A Bot reads what was said since its last turn when its next one starts, up to 40 messages.

#### One Bot replies for the room

A room can have a speaker, the only Bot that replies to the user. A message that names nobody then goes to the other Bots first, and the room keeps a gather for it.

1. While the gather is `collecting`, the last message of each of the other Bots becomes a report and does not show in the timeline. The app folds the reports under the message of the user.
2. When no Bot has a turn, a worker or an open question left in the chain of that message, the speaker gets the message and all the reports. The gather is `asked`.
3. The reply of the speaker shows in the timeline and closes the gather. If it names another Bot, the gather collects once more.

A Bot that fails, is stopped or has nothing to add counts as missing, and the speaker says so. The reports do not count as Bots that wake each other. An `@` reaches another Bot directly, for that message only. When the speaker leaves the room, its open reports go to the timeline and every Bot replies again.

The user picks the speaker in the menu of the room, or types it, like "only Pip respond to me" and "everyone respond". `speaker-command.ts` takes a sentence for a command only when every word in it belongs to such a command. It misses unusual wording rather than silence Bots by mistake. A small model read our test phrases as well, but added about two seconds to each message.

#### Choosing responders

For an unaddressed request in **Auto**, one tool-free call uses a room member’s model. It usually picks one Bot and can choose several for independent tasks. A member using the daemon default takes precedence, with ties settled by stable Bot ID. The order of the member list only affects display. The call includes the current request, up to eight earlier room messages and the members’ names and descriptions. When a description is missing, a short excerpt of instructions can fill in only if the Bot and selector have the same provider and account settings. A Bot following the provider default shares excerpts only with a selector that also follows that default. The selector has no access to private chats, memories or tools. The usual secret redaction applies.

The daemon reserves a place in each eligible Bot’s inbox before asking the model. It decides one message at a time per room, outside the database transaction. Later messages for that Bot queue behind an undecided request. Only validated selections keep their places. Removing and re-adding a Bot gives it a new seat, so an old selection cannot wake it. Stop all clears outstanding decisions. A restart retries an unfinished decision and preserves delivery order.

If the provider fails, the 15-second deadline expires or the model gives an invalid choice, the room asks you to resend with an @mention. The deadline includes time spent waiting for model capacity. The provider may charge for selection even though it runs outside Bot turns and does not appear in turn usage. You can use @ to skip that call.

Run `npm run verify:room-routing` with a signed-in Codex CLI to check responder choices in a temporary room. It makes ten live selection calls and two direct requests with scripted replies. In a local run, the ordinary requests took 3.3 to 5.5 seconds each including selection. Actual times depend on the provider.

### Limits

Each message of the user starts a chain, and everything that follows from it belongs to that chain.
In one chain, Bots can wake each other 6 times, in a room or with `send_to_agent`. After that, a room shows a note and `send_to_agent` fails with a reason. The next message of the user starts a new chain.
A chain can start 20 background workers, and a conversation can have 5 at a time. A worker cannot start workers.

### Background workers

A worker is a session with one task and the memory, tools and model of its parent.
New instructions reach it before its next model call. If its turn ends first, they start another turn, and the worker counts as running until that one ends.
When a worker ends, its parent gets one message. The message wakes the parent, except when the parent itself stopped the worker. Then it waits for the next turn, because the parent already knows. Stop all in a room also stops the workers of its Bots, and their messages wait in the same way.
A worker that asked a question stays listed after it ends. The answer starts another turn, and the parent gets one more message when that turn ends.

### Transcripts

`read_transcript` gives the words of the user and the Bot, and the name and outcome of each tool call. It leaves out arguments and output, because they can hold anything.
It also removes known secrets, text that has the shape of a credential, and masked values such as `sk-...abcd`. This finds common shapes, not every secret that somebody typed.

## MCP servers

The daemon starts each server when it first needs it.
If a server dies during a call, the call returns an error and the next call starts a new server. The daemon does not retry, because the tool may already have run. It repeats a call only when a remote server refuses it because the session is gone, which means that the tool did not run.

If a tool declares an output schema, the daemon checks each result against it. A result that does not match becomes an error that says the tool ran and includes its text output, or the structured result if there is no text. The check uses JSON Schema 2020-12 and ignores `format`. If a schema cannot be used, or takes more than five seconds to check, the daemon logs that and does not check the result.

## Connectors

A connector is an MCP server that you add through the API instead of the configuration. Both kinds share one client and one set of tool names.

### Connected app reviews

Auto-review checks connected app calls even when the adapter marks a tool safe. The adapter uses `safeTools` and saved read-only hints to decide which operations it can repeat after a crash. If a connector loses its read-only hint before dispatch, the adapter stops a pending automatic read. It refreshes the tool list on reconnect and when the server reports a change.

You cannot replace a connector or its token while a chat has an open call to it. For servers in `mcpServers`, an approval follows the tool name. Reusing a name for another server can send a pending call to the new server.

### When a change takes effect

A change applies to the connector at once, and new sessions see it at once.
An open session follows the rules in [Memory and summaries](#memory-and-summaries), because its tool list is fixed between two summaries:

- New tools reach it at its next summary.
- If you turn a connector off or disconnect it, the session writes a summary before its next message and then offers the current tools.
- A connector that needs a new sign-in, or that the daemon cannot reach, keeps its tools. A call to one returns an error that says why. If the session writes a summary during that time, it loses those tools until a later summary.

### When a connector counts as connected

A connector is connected only after its server has listed its tools with the current sign-in.
Marketplace connectors that support browser authorization must offer it by default. Open the page on the computer running the interface, even when the daemon runs elsewhere. Keep provider credentials on the daemon. Test Connect on a clean profile without a CLI or a pasted token, including cancellation and retry. The GitHub browser test in `e2e/github.spec.ts` exercises this rule in CI.

### Where a sign-in through Home comes back

A service ends a sign-in by sending the browser to `127.0.0.1`, which is the computer with the browser. When Home runs on another computer, the desktop app takes that page in `src-tauri/src/sign_in.rs` and sends its address to Home.

- The app opens a free port first and sends only its number. The daemon writes the address itself, so no client can name another host.
- The daemon registers a new client for each sign-in, so a service that compares the whole address accepts the new port. A client ID that the user made has a fixed address. For it, the daemon keeps its own port and the app tries to listen on the same number.
- The app listens on `127.0.0.1` only, and only while the sign-in waits. It accepts one path, one `state` and its own `Host`. It stops after a cancel, a sign-out, 15 minutes, or an end on another device.
- The tokens and the PKCE verifier stay with the daemon. The app holds the code only to pass it on, and logs neither the code nor the address.
- Pasting the address stays as the fallback. With a local daemon the app does not listen, because the daemon takes the page itself.

GitHub, Google, and Vercel MCP check the token themselves. For a read-only Vercel connection, the daemon checks the token or CLI sign-in before it lists tools. Tailscale is connected when the device of one of its accounts is online.
If the service refuses the sign-in later, the connector asks for a new one. **Reconnect** repeats the check at once.

### Sign-ins of programs

A connector can use the sign-in of `gh` or `vercel` on this computer. The daemon saves only that choice, never a token.
It asks `gh` for its token before each request and never writes it down. It runs `vercel api` for each call, and never sees its token.
It ignores variables such as `GH_TOKEN` and `VERCEL_TOKEN`, so only a sign-in that you made in the program itself counts.

### Tailscale accounts

Each Tailscale account is a separate process, `orbit-tailnet`, that joins the tailnet as its own device. It uses [`tsnet`](https://tailscale.com/kb/1244/tsnet), so it needs neither root nor an installed Tailscale, and it does not touch the network settings of this computer.
The daemon talks to the process over its standard input and output, so the process opens no port on this computer for it.
The keys of the device are in `tailscale/<id>` in the home of the daemon, in a folder with mode `0700`. Sandboxed commands cannot see that folder. `agentctl backup` does not copy it, so after a restore you sign in again. The keys are also the only way to sign the device out. If that fails when you remove an account, Skydocked keeps the folder and tries again at its next start.
A variable such as `TS_AUTHKEY` in the environment of the daemon does not reach the process. Only a sign-in that you finish in the browser adds an account.
The tools give a bot the names, addresses, and state of devices. Auto-review checks reads and changes, including `add_tailnet` and `set_default`.

### Keys and sign-ins

The daemon stores the keys and tokens of connectors in `secrets.json`, next to your other secrets. It writes a temporary file with mode `0600` and renames it, so a crash cannot leave half a file.
The model cannot name these values with `{{secret:NAME}}`. If one appears in text, the daemon replaces it with `[redacted:connector <name>]`.
Disconnecting deletes the values from the file. It does not revoke them at the service, so revoke a token there if it may have leaked.

The browser returns from a sign-in to `/oauth/callback`, which cannot send the daemon's token. The daemon accepts the call only with the random `state` of a sign-in that is waiting, and only once. A sign-in expires after 15 minutes.
The daemon renews an access token one minute before it expires, or when the server refuses it. A token that lives for less than two minutes is renewed when half of its time is left. The daemon sends the renewal only to the address where you signed in, so a service that moves that address needs a new sign-in. If the service refuses to renew it, the connector needs a new sign-in. If the service only fails for a while, the daemon keeps the sign-in.
The daemon renews at most 20 times in two minutes for one connector. After that, a call that needs a new token returns an error until some of those two minutes have passed.
A replaced token stays hidden for at least two minutes, which is longer than a call that used it can run.
A new sign-in does not stop calls that are running. They finish on the old connection. If the server refuses one of them, the daemon returns an error and does not send the call again with the new sign-in.
An older renewal that ends after a new sign-in changes nothing, even if the service gave the same tokens again.
To find out where to sign in, the daemon first asks the MCP server with `GET`. If the answer does not name both the sign-in address and the permissions to ask for, the daemon also sends the first request of a normal connection, because some servers name them only there. If that second request fails, the sign-in goes on with what the first answer gave.
During a sign-in, the daemon checks each redirect before it follows it. It goes only to `https` addresses, or to this computer if the MCP server also runs here.
When the daemon stops, it waits up to three seconds for a renewal that is running, so that it can save the new token. After that it saves nothing.

Google's address ends in `v1self`. Google offers it for clients that cannot show Google's own confirmation prompts, so the approvals of the daemon are the only check before a write.

### API keys of providers

`src/saved-keys.ts` keeps the API keys of model and speech providers in `provider-keys.enc`, and only its key in the keychain. Provider credentials have their own store, independent of the Vault lock and backup.

At the start, the daemon moves the keys that it finds in `secrets.json`. It writes the encrypted file, reads it back, and only then removes the text. A key in `secrets.json` replaces the saved one, because it is there only if a move did not finish or a person added it later. If the keychain does not open and there is no encrypted file yet, the keys stay in `secrets.json` and still work.

The daemon waits up to two seconds for the keys before it answers requests. A locked keyring takes longer, so the daemon starts without them. It then refuses new messages with the reason, as for a locked Vault, and the next message tries again. Without a saved key, nothing asks for the keyring.

### Vault forms

`src/cards/vault-form/` lets a Bot ask for a secret without seeing it. The form is a call that waits for approval, so it survives a restart and ends with **Stop** like any other. The event log holds the questions and never the answers.

The answer has its own endpoint. The daemon hides the secret values, writes the whole entry to `vault.enc`, and only then approves the call. So an approved form is always a saved one: the approval route refuses a form, and no rule can allow the tool.
Saves wait for each other. A second submit joins the first one while it runs, and gets `already_saved` after it.
An entry also holds the values that it replaced and the call that saved it. When the daemon reads the Vault, it takes back each entry whose call was never approved. That covers a crash, a failed write, and a form that was closed during the write.

No turn calls a model or runs a tool until the Vault is open, because the daemon cannot redact values that it has not read. With a locked keyring the daemon still starts, but it refuses new messages and chats with the reason, because their text can repeat a saved value. The next message tries again. A Vault without entries never asks for the keyring.
The encrypted Vault keeps replaced secrets on this computer so the daemon can still redact them. Backups include only the current fields of each form.
The daemon can show nonsecret fields such as user names and addresses in tool output. Otherwise your own email address would disappear from your chats. A field that sounds like a password, a key or a code must be secret.

### Google accounts

`src/google/` signs in to Google with one Desktop client, PKCE, and a loopback address (`/callback` on the port of the daemon). The client ID and secret come from a complete pair in the environment or `secrets.json`, or from the Desktop client packaged with Skydocked. A hash of the packaged client ID separates its account file and keychain entries from manual sign-ins. No answer contains the secret, and `{{secret:NAME}}` cannot name either value.

The daemon keeps one refresh token for each Google account, in the Secret Service or in the encrypted file of `src/keychain.ts`. The key of that file is next to it with mode `0600`, so it protects a copied file but not a copied home. Access tokens stay in memory.

Google limits refresh tokens to 100 for each account and client, so services share one. A Desktop client cannot rely on `include_granted_scopes`, because [Google does not support incremental authorization for installed apps](https://developers.google.com/identity/protocols/oauth2/native-app). The daemon sends the parameter, and then compares the granted scopes with those that the services of the account need. If some are missing, the browser goes on to a second page that asks for all of them. A token that covers fewer services never replaces a saved one.
Connect all requests fresh consent for the full set of scopes. For one app, the daemon requests consent when the account has no usable grant or the saved grant lacks the new permissions.

All changes to one account wait for each other. Calls that need a new access token at the same time share one renewal, and a removal waits for a renewal that is running. The daemon renews a token about five minutes before it ends.
Only `invalid_grant` and `admin_policy_enforced` end a sign-in. The daemon then deletes the refresh token, sends nothing more for that account, and shows **Reconnect**. If the keychain does not return the token, **Reconnect** appears too, and goes away when the keychain returns it again. Every other failure keeps the sign-in.

Each service has its own default account. Each call names its account, so the approval shows whose data it reaches. Changing the default leaves pending calls on their original account.

### Slack

`src/connectors/slack/` holds the workspaces, and `src/triggers/` turns their events into runs of routines. The tokens are in the same keychain as those of Google. No answer, file, or log line contains one.

`POST /slack/events` is the one address that may face the internet, so it needs no token and no local `Host`. The daemon checks the HMAC signature over the raw body, and its age, before it reads the JSON. The signing secret that fits also tells which app sent the request.
Several Slack apps can be in one workspace. An event counts only if it comes from the app that the user connected there. The signing secret shows that for the Events API, and the app ID that Slack sends when a socket opens shows it for Socket Mode.

Anybody in a channel can write an event, so an event never adds rights. It reaches the routine between two random markers, as data. The delivery line counts only in the saved instructions of a routine, never in an event. When a run starts, the daemon records its instructions and the IDs of the workspace and channel in `deliveries`. Both must hold again when the daemon is ready to post, and that one check is final. A later edit can therefore stop a delivery, but cannot add one or send it elsewhere.
The reply to an event can go to a channel without a question. The daemon therefore holds it back if the instructions of the run had memory, skills that you wrote, connected or downloaded, or the names of secrets in them, or if it used a tool that did not ask the user. For the same reason, no rule can let `post_message` run without a question.
The daemon stores an event before it answers Slack, and looks up the names of its channel and sender afterwards. Until the keychain has returned the signing secrets, it answers 503, so Slack sends the event again. A trigger remembers the last event that the daemon took before its settings changed, and takes only newer ones. The key of each event stays for two days without its content, so a copy that Slack sends again does not count as new. It repeats a lookup that fails for up to an hour, and keeps the events of the workspace in order meanwhile. When 1,000 events of a workspace wait, it does not acknowledge more, so Slack sends them again.
Each match gets the ID of its run before the run starts. After a crash, the daemon asks for the same run again, and `Routines.runNow` answers with the one that exists. Slack has no such key for a post, so the daemon marks a delivery before it posts, and never repeats a marked one. If it stopped during the post, the Slack page says that the reply may be missing. A delivery without the mark was never sent. The daemon tries it when it starts and every 30 seconds, until the keychain has returned the tokens. It deletes the record once the reply is posted, refused, or held back.

Triggers and matches are in `slack.sqlite`, not in the main database. `SlackTriggerEvent` has the fields that a general trigger engine needs (`source`, `type`, `dedupeKey`, `payload`, and `receivedAt`), so such an engine can take over the queue later.

## When the database is locked

If another program holds a write lock on the database for more than five seconds, a session can stop in the middle of a turn. The log says so, and the session continues when you restart the daemon.

## Left out of version 1

- The API sends whole messages, not single tokens.
- If the model refuses, the turn fails. The daemon does not try another model.
- The browser does not read the text of frames, or upload and download files.
- In the live view you cannot drag, right-click, or copy from the page.
- There is no graphical client.

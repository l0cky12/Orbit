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
- A safe tool is run again, because it only reads. This includes the MCP tools you list in `safeTools`, so list only tools that are safe to repeat.
  If you take a tool off that list, a call that has not run yet returns an error, and the model has to ask again.

The daemon cannot know whether an interrupted call took effect. It reports that instead of guessing.

A turn that waits for approval still waits after a restart. A decision counts once, and a second, different decision gets an error.

## Approval happens outside the conversation

The daemon decides whether a call needs approval from the tool's name and its arguments. The model has no say in it.
Text in a file or in tool output can persuade the model to ask for a write. It cannot approve one.
`remember` also needs approval, because every later session reads what it saves.

## Secrets stay out of the log and the model

The daemon puts a secret into the arguments only when the tool runs. The event log keeps the placeholder.
Before the daemon stores or sends text, it replaces each secret with its name. It also looks for the JSON, URL, base64, and hex forms.
It finds base64 and hex even when a program wraps them over several lines. In a secret with several lines, it looks for each line of 8 or more characters.
The daemon's own token, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` are replaced too.

Claude signs its thinking blocks, and the API rejects a block that has changed. If a reply contains a secret, the daemon leaves the thinking out.

If you add a secret after its value was already stored, the daemon hides it whenever it reads the log, the memory, or the jobs.
The old text stays in the database file. To remove it, stop the daemon and delete the database, which also deletes your sessions, memory, and jobs.

Four cases get through:

- A command that changes a secret in another way, such as reversing it or printing half of it.
- A secret that is split between stdout and stderr.
- A secret that an MCP server writes to its error output in parts, with a pause of 200 ms or more between them.
- A credential from `ant auth login`, because the daemon does not read it.

## What the workspace protects

The file tools cannot leave the workspace. They resolve symbolic links first and then check the real path.
On Linux they then open each folder from inside the one before it, so a program that swaps a folder for a link cannot redirect them. On other systems that gap remains.

`run_command` runs each program inside bubblewrap, a small Linux tool that gives a program its own view of the system. The program sees:

- The workspace, which it can change.
- The system programs in `/usr`, and the settings in `/etc` that programs commonly need. Both are read-only.
- An empty `/tmp`, which is deleted when the command ends.
- Its own processes, and no others.

Your other files, the daemon's token, and its database do not exist inside.
Bubblewrap uses the same kernel features that containers use. It needs no image, no background service, and no root access.
If bubblewrap cannot start, the daemon logs the reason and does not offer `run_command`. The other tools still work.

Some things stay open:

- A command can use the network, and that includes services on your own computer.
- An MCP server runs as your user, with access to all your files. Bubblewrap does not cover it.
- An MCP server starts in the workspace. A file that a command leaves there, such as `.npmrc`, can change how that server starts next time.
- A bug in the Linux kernel could let a program out.

Read a command before you approve it. `agentctl` prints control characters as codes, so they cannot hide part of a command.

## Commands leave nothing behind

When a command ends or runs out of time, the daemon kills its bubblewrap process. The kernel then ends everything the command started.
The same happens when the daemon itself is killed.

The daemon also marks the environment of every command and MCP server. It kills every process that has the mark when it stops, and again at startup. MCP servers depend on this, because they run outside bubblewrap.
The mark needs `/proc`, so it works only on Linux. A server process that clears its environment can survive.

## Memory and summaries

Every session gets all saved facts in its system prompt. A session that is already open gets new facts with your next message.
A deleted fact stays in an open session until its next summary. A tool or MCP server that you add also reaches the session then. If `run_command` or a whole MCP server is gone, the session writes a summary before its next message and offers the current tools. If a server only renames or removes one of its tools, an open session offers the old tool until its next summary, and a call to it fails. It does not edit the old tool list, because Claude ties its thinking blocks to the tools it was offered.

When a conversation reaches `compactAtTokens`, the next turn starts with a summary of it. The events stay in the log.
The daemon summarizes only between turns, so one very long turn can still outgrow the model's context and fail.
When the API rejects a request with status 400 or 413, the daemon records `request_rejected`, and the next turn starts with a summary.
If the conversation is too long even to summarize, the daemon sends a shortened transcript instead.
The transcript keeps the first entry and the newest ones, and cuts the end of a long entry. If the API rejects that too, the daemon tries again with a quarter of the size, down to about 2,000 bytes by default.

## Skills are guidance, not rules

A skill is a Markdown file in the home, outside the workspace, so file tools and commands cannot change it.
The model can save or delete one only with `skill_save` and `skill_delete`, which wait for your approval.

The system prompt has the name and the description of each skill, after the rules, and says that a skill cannot change them.
A model can still follow bad advice in a skill. The approval gate does not depend on the model: a skill cannot approve a call or make a tool safe.

The daemon opens only files inside the folder of the skill, and it follows no symbolic link.
It replaces the value of a secret with its placeholder before it stores or shows a skill.

## Scheduled jobs

Each job stores its next run time. The run, the new session, and the next time are written in one transaction, and a unique index allows one run for each time slot.
If the daemon was off for several slots, it runs only the latest one.

## MCP servers

The daemon starts each server when it first needs it.
If a server dies during a call, the call returns an error and the next call starts a new server. The daemon does not retry, because the tool may already have run.

If a tool declares an output schema, the daemon checks each result against it. A result that does not match becomes an error that says the tool ran and includes its text output, or the structured result if there is no text. The check uses JSON Schema 2020-12 and ignores `format`. If a schema cannot be used, the daemon logs that and does not check the result.

## When the database is locked

If another program holds a write lock on the database for more than five seconds, a session can stop in the middle of a turn. The log says so, and the session continues when you restart the daemon.

## Left out of version 1

- The API sends whole messages, not single tokens.
- If the model refuses, the turn fails. The daemon does not try another model.
- There is no graphical client.

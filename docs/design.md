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

The daemon cannot know whether an interrupted call took effect. It reports that instead of guessing.

A turn that waits for approval still waits after a restart. A decision counts once, and a second, different decision gets an error.

## Approval happens outside the conversation

The daemon decides whether a call needs approval from the tool's name and its arguments. The model has no say in it.
Text in a file or in tool output can persuade the model to ask for a write. It cannot approve one.
`remember` also needs approval, because every later session reads what it saves.

## Secrets stay out of the log and the model

The daemon puts a secret into the arguments only when the tool runs. The event log keeps the placeholder.
Before the daemon stores or sends text, it replaces each secret with its name. It also looks for the JSON, URL, base64, and hex forms.
The daemon's own token, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN` are replaced too.

Three cases get through:

- A command that changes a secret in another way, such as reversing it or printing half of it.
- A secret that is split between stdout and stderr.
- A credential from `ant auth login`, because the daemon does not read it.

## What the workspace protects

The file tools cannot leave the workspace. They resolve symbolic links first and then check the real path.

`run_command` is weaker. The daemon checks the working directory, the program path, and each argument that looks like a path.
It cannot check what the program does after it starts. An approved program can open any file that your user can open, including the daemon's token.
MCP servers also run as your user, and nothing limits them to the workspace.

Your approval is the protection there. Read a command before you approve it.
A stronger limit needs help from the operating system. On Linux that means Landlock, namespaces, or a separate user account.
Version 1 has none of these.

## Commands leave nothing behind

Each command gets its own process group. When it ends or runs out of time, the daemon kills the group.
A process can leave its group, so the daemon also marks the environment of everything it starts.
It then kills every process that has the mark. It does this at startup too, which cleans up after a crash.
The mark needs `/proc`, so it works only on Linux. A program that clears its environment and leaves its group survives.

## Memory and summaries

Every session gets all saved facts in its system prompt. A session that is already open gets new facts with your next message.
A deleted fact stays in an open session until its next summary. The same is true of changes to tools and MCP servers.

When a conversation reaches `compactAtTokens`, the next turn starts with a summary of it. The events stay in the log.
The daemon summarizes only between turns, so one very long turn can still outgrow the model's context and fail.

## Scheduled jobs

Each job stores its next run time. The run, the new session, and the next time are written in one transaction, and a unique index allows one run for each time slot.
If the daemon was off for several slots, it runs only the latest one.

## MCP servers

The daemon starts each server when it first needs it.
If a server dies during a call, the call returns an error and the next call starts a new server. The daemon does not retry, because the tool may already have run.

## Left out of version 1

- The API sends whole messages, not single tokens.
- If the model refuses, the turn fails. The daemon does not try another model.
- There is no graphical client.

# Prototype results

Three choices were settled by measurement on 2026-12-22.
The computer had 10 cores and ran Node 20.19.2. The load average was about 3.0 for the first choice, and about 1.1 for the other two.
Run the scripts again with these commands:

```sh
npx tsx prototypes/exec.ts
npx tsx prototypes/mcp.ts
npx tsx prototypes/memory.ts
```

## Run each command in a new process

The choice was between a new process for each call and one shell that stays open.
The script also measures a new process inside bubblewrap, which is what the daemon uses.

| | New process | New process in bubblewrap | Open shell |
|---|---|---|---|
| Median time for `echo` | 3.11 ms | 14.94 ms | 0.33 ms |
| Range | 2.34 to 5.57 ms | 13.78 to 20.08 ms | 0.20 to 0.79 ms |
| Correct exit codes | 10 of 10 | 10 of 10 | 10 of 10 |
| State leaks into the next call | No | No | Yes |
| Background children alive after a timeout | 0 of 5 | 0 of 5 | 0 of 5 |
| `setsid` children alive after a timeout | 5 of 5 | 0 of 5 | 5 of 5 |

Each side ran `echo` 500 times, in turn, with no wrong output.

The daemon starts a new process. The open shell saves about 2.8 ms for each call.
In exchange, a `cd` or an `export` in one approved command changes the next one, so you cannot judge a command by reading it.

Without bubblewrap, neither side stopped a child that left its process group. Inside bubblewrap, the kernel ends every process of the command.
Bubblewrap adds about 12 ms for each call. That is small next to a model request, and it also hides your other files from the command.

The prototype passes a command string to `bash` on every side. The daemon starts the program directly, so its own time per call differs.

## Talk to MCP servers over stdio

The choice was between stdio and Streamable HTTP, with `@modelcontextprotocol/server-everything` 1.0.0.

| | stdio | Streamable HTTP |
|---|---|---|
| Median time to the first tool list | 337 ms | 479 ms, or 16 ms if the server already runs |
| Range | 325 to 357 ms | 471 to 508 ms, or 14 to 21 ms |
| Median time for an `echo` call | 0.35 ms | 2.95 ms |
| Server killed during a call | Error 309 ms into the call, about when it was killed | Error only at the 5,000 ms timeout |
| The client learns that the server died | Yes | No |
| The same client works after a server restart | No | No |
| Time for a new client after a restart | 327 ms | 15 ms |

Startup ran 7 times on each side. The `echo` call ran 300 times on each side, with no wrong reply. The kill and the restart ran once.

The daemon uses stdio. It learns at once that a server died, and it owns the server process.
HTTP is better for a server that already runs or that several clients share. Version 1 has neither case.
Both sides need a new client after a restart, so the daemon creates one for the next call.

## Put every saved fact in the prompt

The choice was between a Markdown list of all facts and a SQLite FTS5 search.
The test has 20 facts. Each has one question that shares words with the fact, and one that does not.
Recall counts how often the needed fact reached the prompt. It does not test the model's answer.

| | Same words | Other words | Tokens for each question |
|---|---|---|---|
| Markdown, all facts | 20 of 20 | 20 of 20 | 240 |
| FTS5, all words must match, 5 results | 15 of 20 | 0 of 20 | 5 |
| FTS5, any word matches, 3 results | 20 of 20 | 0 of 20 | 12 |
| FTS5, any word matches, 5 results | 20 of 20 | 0 of 20 | 13 |

Tokens are estimated as four characters each, and averaged over both kinds of question.
The second kind of question was written to avoid the words in the fact, so 0 of 20 is the worst case for FTS5.

The daemon puts every fact in the prompt. At this size, 240 tokens buy full recall.
The cost grows with each fact, so `memoryTokenBudget` stops it at 8,000 tokens, which is roughly 650 facts of this length.
Search becomes worth another look when real use reaches that limit.

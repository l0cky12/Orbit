# Concurrent requests in one Bot chat

Send or press Enter while the Bot works. Replies appear in completion order. Use Reply on a request or result to continue that work, including after a restart. The composer shows one short phrase for the newest running request, such as “Grabbing PDFs…” or “Checking the forecast…”. When it finishes, the line returns to the remaining work. Queued requests and requests waiting for approval do not take over that line. Only an intentional Reply adds a quote to a message. To cancel just one request, open the original message’s menu (long press on the phone) and choose **Stop request**. Approval cards stay in the chat.

On desktop, you can start a voice call with the same Bot while it works on a typed request. For example, send “Check my calendar” and use the voice button to ask about the weather. The calendar reply goes to chat even if you hang up first. If an approval card is open, review it before starting the call.

## Delivery and ownership

Desktop and phone chat sends use the existing message endpoint with `?concurrent=1`, a client-generated `turnId`, and optionally `&replyTo=t123` or `&replyTo=e123` for a visible event. The server validates the event against the chat family. A retry must reuse the same turn ID. A 202 response means the daemon committed the request or already has that ID. Older callers and voice calls keep their original session protocol.

The visible session stays on the Bot roster. A standalone request creates a private session whose UUID doubles as the stable task ID. A single SQLite transaction records creation, parent, Bot, original request and first turn. Existing event sequence numbers order the merged transcript. The merged API returns the chat ID plus task metadata. The engine always folds one private history. Its existing memory, permission checks, provider selection, skills and tools still apply. The Bot can deliberately use a quoted answer or the existing transcript tool. The model request also holds a short view of the other requests. See [What a request sees](#what-a-request-sees).

## What a request sees

The user sees one chat, so the Bot does too. A request without a Reply gets the eight newest exchanges of the other requests in that chat, in the order of the chat. The three newest keep up to 4,000 bytes for each side, the others 600. A local model has less room, so all of them keep 600. A request that still runs shows its text and a note that the work goes on. So the Bot can tell what “it” means even if the message went to the wrong session.

- The view ends where the message arrived. An answer that comes later does not enter it, even if the message waits for a model slot.
- The view holds only what the chat shows: the words of the user and the final answers. Tool calls, their results and thinking stay in their own request.
- Only requests to the same Bot, provider and account count. A request with a file, a voice call, a card, the words of another Bot or a cloud computer stays out, and so does everything after it in the same session.
- An answer that used a tool or a picked skill can repeat the words of a stranger. A request that sees one counts as one that read them itself, so the same approval cards appear.
- A Reply names its topic, so it sees only that topic.

`npm run eval:chat-topics -- --set=holdout --out=<folder>` scores whole answers. It seeds a chat in a daemon, sends the message, gives the resulting request to a real model and has another model check which topic the answer is about. `scripts/chat-topics/cases.json` holds invented chats with two to five topics. The fix of December 31, 2026 was chosen without a look at the held-back ones. They are no longer blind, so write new ones before you tune anything on them.

## Which topic a message continues

A message without a Reply starts a new request or continues an earlier one. The chat does not show which. `src/chat-routing.ts` decides with local rules, in this order:

1. A Reply, or an answer to a question card, names its topic. Anything else typed under a card is a new message.
2. **Stop** and **cancel** end a request only if its words match or it is the only one running. Otherwise the chat asks. With nothing running, "cancel my gym membership" is an ordinary request.
3. A message that is complete by itself is new, also when it shares words with an old one. "Check your apps and see if they work" explains its own "they".
4. A message that points back, such as "and what about VLANs?", continues the topic that uses its words. A tie goes to the newer topic.
5. If it names nothing, such as "make it shorter", it continues the newest answered topic of the last 20 minutes.
6. "The hotel" or "that invoice" in a short message continues the topic that asked about it. A short reply answers the last question of the Bot.

If the guess is wrong, the request still sees the recent chat. A new request does less harm than a wrong topic. So that is the default. The chat asks which request to continue only before something that is hard to undo, such as "pay the invoice" with two invoices.

"Ok, back to the exam" points back in words that no topic uses. Only then the daemon asks a small model of the same provider and account, currently Haiku for Claude. It sends up to 24 topics, with 160 characters of each request and answer, and accepts only a number from that list. No transaction is open during the call. An error, or no answer within 6 seconds, makes the message a new request. The daemon answers the send after this decision. If it restarts first, the app keeps the text and sends it again with the same turn ID. Other providers skip the call.

The router looks at the most recent 80 user turns and any older active requests. A complete request without words such as "the" or "that" skips this lookup. Use Reply for anything older.

`npm run eval:chat-routing -- holdout --model=claude-haiku-5-5 --repeat=3` scores the router against invented, labeled messages in `scripts/chat-routing/cases.json`. After a change that follows from the held-back results, those messages are no longer a blind test. Write new ones first.

## Capacity and recovery

The event log is the source of truth. An accepted open turn is runnable after a restart. A follow-up to an active request waits in `chat_pending` until the same session is idle. Starting it or canceling it consumes that row. Open approvals, questions, tool starts, results, retries and turn endings use the existing durable events plus `model_deferred`. Scheduling uses round-robin admission among ready Bot owners. The default `chatConcurrency` is 3 simultaneous chat model calls. Set `chatProviderLimits` by configured provider name to lower an individual limit. Each setting accepts 1 through 32. Waiting for approval or a retry consumes no model slot. A provider HTTP 429 can defer a call twice. Delays over five minutes fail visibly.

The daemon serializes device actions, potentially mutating calls to the same MCP server, memory edits and workspace writes. File checks use the observed revision or the revision at proposal. Memory edits compare a snapshot of the visible facts before committing through the existing transactional store. A stale proposal requires reconciliation. Command tools and external editors can change arbitrary resources outside these checks. A lost result for a mutating MCP call or an interrupted action requires review. Check the external system before asking for another attempt.

## Migration and rollback

Schema 11 adds derived task ownership and waiting-message tables, indexes and event triggers. The existing upgrade mechanism backs up the previous SQLite database. Existing chat events, memory, approvals, routines and sequential follow-up queues stay in place. Already queued messages retain the existing edit, pause, resume and cancel controls. For coordinated Home deployments upgrade the daemon first.

For rollback, stop clients and the daemon. Preserve the complete current data directory, including SQLite WAL files and the Vault. Restore the matching pre-upgrade database backup into a separate copy of that directory with the daemon stopped and without newer WAL or SHM files. Run the matching older binary against that copy. Preserve the upgraded copy for messages and decisions created since the backup. An older binary cannot read the new schema. Do not lower the schema version manually or replay external writes from an old backup.

## Checks

Run `npx vitest run test/chat-routing.test.ts test/concurrent-chat.test.ts test/db.test.ts` for the routing, dispatcher and migration. Run `npm --prefix e2e test -- chat-follow-ups.spec.ts` for desktop and narrow layouts. After `npm run build`, run `npm --prefix apps/mobile run test:live` for the phone client against isolated daemon and relay processes. The providers and MCP servers in these tests are controlled fixtures.

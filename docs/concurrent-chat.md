# Concurrent requests in one Bot chat

Send or press Enter while the Bot works. Replies appear in completion order. Use Reply on a request or result to continue that work, including after a restart. The composer shows one short phrase for the newest running request, such as “Grabbing PDFs…” or “Checking the forecast…”. When it finishes, the line returns to the remaining work. Queued requests and requests waiting for approval do not take over that line. Only an intentional Reply adds a quote to a message. To cancel just one request, open the original message’s menu (long press on the phone) and choose **Stop request**. Approval cards stay in the chat.

On desktop, you can start a voice call with the same Bot while it works on a typed request. For example, send “Check my calendar” and use the voice button to ask about the weather. The calendar reply goes to chat even if you hang up first. If an approval card is open, review it before starting the call.

## Delivery and ownership

Desktop and phone chat sends use the existing message endpoint with `?concurrent=1`, a client-generated `turnId`, and optionally `&replyTo=t123` or `&replyTo=e123` for a visible event. The server validates the event against the chat family. A retry must reuse the same turn ID. A 202 response means the daemon committed the request or already has that ID. Older callers and voice calls keep their original session protocol.

The visible session stays on the Bot roster. A standalone request creates a private session whose UUID doubles as the stable task ID. A single SQLite transaction records creation, parent, Bot, original request and first turn. Existing event sequence numbers order the merged transcript. The merged API returns the chat ID plus task metadata. The engine always folds one private history. Its existing memory, permission checks, provider selection, skills and tools still apply. The Bot can deliberately use a quoted answer or the existing transcript tool. Other tasks' histories are absent from the model request.

The local router looks at the most recent 80 user turns and any older active requests. It scores shared terms in requests and short result excerpts, groups candidates by session, and requires a two-point lead for a match. Ambiguous references ask for clarification. A number or short matching name selects from the persisted choices. Explicit replies work beyond the window. Use Reply for a reference the router cannot resolve.

## Capacity and recovery

The event log is the source of truth. An accepted open turn is runnable after a restart. A follow-up to an active request waits in `chat_pending` until the same session is idle. Starting it or canceling it consumes that row. Open approvals, questions, tool starts, results, retries and turn endings use the existing durable events plus `model_deferred`. Scheduling uses round-robin admission among ready Bot owners. The default `chatConcurrency` is 3 simultaneous chat model calls. Set `chatProviderLimits` by configured provider name to lower an individual limit. Each setting accepts 1 through 32. Waiting for approval or a retry consumes no model slot. A provider HTTP 429 can defer a call twice. Delays over five minutes fail visibly.

The daemon serializes device actions, potentially mutating calls to the same MCP server, memory edits and workspace writes. File checks use the observed revision or the revision at proposal. Memory edits compare a snapshot of the visible facts before committing through the existing transactional store. A stale proposal requires reconciliation. Command tools and external editors can change arbitrary resources outside these checks. A lost result for a mutating MCP call or an interrupted action requires review. Check the external system before asking for another attempt.

## Migration and rollback

Schema 11 adds derived task ownership and waiting-message tables, indexes and event triggers. The existing upgrade mechanism backs up the previous SQLite database. Existing chat events, memory, approvals, routines and sequential follow-up queues stay in place. Already queued messages retain the existing edit, pause, resume and cancel controls. For coordinated Home deployments upgrade the daemon first.

For rollback, stop clients and the daemon. Preserve the complete current data directory, including SQLite WAL files and the Vault. Restore the matching pre-upgrade database backup into a separate copy of that directory with the daemon stopped and without newer WAL or SHM files. Run the matching older binary against that copy. Preserve the upgraded copy for messages and decisions created since the backup. An older binary cannot read the new schema. Do not lower the schema version manually or replay external writes from an old backup.

## Checks

Run `npx vitest run test/concurrent-chat.test.ts test/db.test.ts` for the dispatcher and migration. Run `npm --prefix e2e test -- chat-follow-ups.spec.ts` for desktop and narrow layouts. After `npm run build`, run `npm --prefix apps/mobile run test:live` for the phone client against isolated daemon and relay processes. The providers and MCP servers in these tests are controlled fixtures.

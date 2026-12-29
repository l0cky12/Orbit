# Chat with Marlow

Send a message and read the reply in the same conversation.

## Sub-features

- `send` posts the draft and clears the composer.
- `reply` shows a new Bot message after the user's message.

## How to get to it (user POV)

Open Marlow, type in Message Marlow and press Enter or click Send.

## Driving it with Playwright

Preconditions: Open `/?demo` with Marlow selected and no pending reply.

Run `app/.agents/skills/verify/run chat`.

- Fill `#composer-input` with `Hello from Playwright` and press Enter. Expect the user bubble and the Thinking status.
- In a fresh context fill the same field with `Hello from Playwright` and click the button named Send.
- For both paths require a nonempty Bot bubble after the new user message and an empty composer.

## Gotchas

Marlow already has replies. A visible old bubble cannot prove a new reply. Use `waitForBotReply(page, message)` to check message order.
The demo picks its reply from keywords in the message (`app/src/core/script.ts`). `send`, `message`, `invite` and `email` each produce a mail draft card, and other words produce pictures, questions, approvals or files. Use the same greeting for both controls to exercise a text reply.
No spec covers file attachments, simulated dictation or the `/` skills menu. All three work in the demo and need a manual drive.

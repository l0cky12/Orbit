# Decide a tool request

Allow or deny Sprocket's proposed pull request and see the decision in chat.

## Sub-features

- `once` records a single Allow or Deny decision.
- `keyboard` confirms one action with Tab and Enter.
- `reload` keeps a denied request settled.

## How to get to it (user POV)

Select Sprocket and find the Approval request card. Use Allow or Deny.

## Driving it with Playwright

Preconditions: Open `/?demo&bot=sprocket` for each decision. Require Waiting for your approval and the question about opening a pull request.

Run `app/.agents/skills/verify/run approvals`.

- Click Allow by exact button name. Expect the card to disappear, an Allowed receipt for Pull requests in tidepool and a reply about the simulation.
- Click Deny instead. Expect a Denied receipt and Sprocket's refusal to proceed. Reload the page. The receipt remains and the approval card stays absent.
- Focus Deny and press Tab. Press Enter on Allow and check the receipt.

The spec leaves out Stop. Click the stop button beside Waiting for your approval. Expect a Stopped receipt for Pull requests in tidepool that survives a reload.

## Gotchas

A settled card cannot take another decision. Use a new context for each branch. Check the trace for external requests. The demo cannot prove a real pull request or daemon permission change.

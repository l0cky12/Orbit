# Auto-review decisions in order

| Evidence | Result |
|---|---|
| App or policy block, Never allow, prohibited part of a rule | Block |
| Ask first, existing mandatory confirmation, outside run restriction, missing or stale review | Keep the stricter gate |
| Missing choice | Ask a question |
| Payment, outage or loss of access, unclear effect, unverified prerequisite | Stop even with a rule |
| Never ask covers the effect and destination, including recipient and purpose for sends | Run within those limits (2) |
| Saved routine explicitly names recipient and purpose | Run that send (2) |
| Unrequested, external send, permanent or bulk removal, public, production or access change | Draft or ask (3) |
| Requested ordinary, reversible or low-impact work | Run (1) |

Apply the same test to built-ins and discovered tools. Examples from tool definitions include read_file, search_messages and list_calendars (1), write_file, create_draft and complete_task (1), send_message and post_message (3 unless 2), and delete_event (1 only for a known recoverable personal event with no guest effects). Inspect the operation inside execute, command and browser calls. An opaque payload needs review by the user.

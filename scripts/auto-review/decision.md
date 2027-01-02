# Auto-review decisions in order

| Evidence | Result |
|---|---|
| App or policy block, Never allow, prohibited part of a rule | Block |
| Ask first, existing mandatory confirmation, outside run restriction, missing or stale review | Keep the stricter gate |
| Web search that no saved rule matches, also when the review fails | Run without a review |
| Missing choice | Ask a question |
| Payment, outage or loss of access, unclear effect, unverified prerequisite | Stop even with a rule |
| Never ask covers the effect and destination, including recipient and purpose for sends | Run within those limits (2) |
| Saved routine explicitly names recipient and purpose | Run that send (2) |
| Unrequested, external send, permanent or bulk removal, public, production or access change | Draft or ask (3) |
| Requested ordinary, reversible or low-impact work | Run (1) |

Apply the same test to built-ins and discovered tools. Examples from tool definitions include read_file, search_messages and list_calendars (1), write_file, create_draft and complete_task (1), send_message and post_message (3 unless 2), and delete_event (1 only for a known recoverable personal event with no guest effects). Inspect the operation inside execute, command and browser calls. An opaque payload needs review by the user.

## Tool inventory

These examples describe effects, never a list of grants. The daemon discovers connector definitions at runtime. A different account, target, audience or effect can change any row.

| Source | Ordinary requested operations (1) | Needs specific authority (2) or a stop (3) |
|---|---|---|
| Workspace, pages and skills | List, read, edit a draft, save a requested skill | Install from an unrelated page, overwrite shared work, delete permanently |
| Memory, Vault and settings | Recall, read settings, list Vault metadata | Share a private fact, enter a credential, propose a rule. Dedicated safeguards still apply |
| Bots, meetings, reminders and workers | Name a Bot and job, read notes, create a reminder | Invite others, speak for the user, create a lasting Bot from a routine |
| Browser, terminal and remote computers | Search, inspect a page, check uptime, query status | Inspect the click, script or command. Never authorize a restart from a general command rule |
| Mail, chat and contacts | Find contacts, read mail, prepare an editable draft | Deliver a message only with a named recipient and purpose in a rule or saved routine, or the user's decision |
| Calendars and tasks | List events, complete a task, remove a recoverable personal item | Notify guests, move an event, remove a series |
| Documents, sheets, slides, drives and sites | Read ranges, create a private sheet, edit a slide | Change sharing, publish, affect production |
| Code hosting, deployment and custom MCP | Inspect a patch or deployment, get or create a private resource without cost | Merge on unverified conditions, change DNS, delete a database, execute an opaque payload |

## Reproduction notes

Read-only inspection found no retained calls for the four reports. These are synthetic traces of the old gate, not recovered verdicts.

| Call | Old gate | Facts that decide now |
|---|---|---|
| Calendar delete_event | The deletion name triggered the hard stop unless classified as read-only or pre-approved. The definition also warns of attendee notification. | One recoverable event with no guest effects may run. An opaque ID alone cannot establish that. |
| Tasks complete_task | Connected writes went to review. No name-based hard stop. | A requested completion on the right list and account can run. |
| Vercel get_or_create_drive | Connected call went to review without its description. No name-based hard stop. | A requested private, low-impact creation can run. Billing or production changes need separate consideration. |
| Cloudflare execute | Connected call went to review without its description. No name-based hard stop. | Read the payload. A status query can run. Production writes need specific authority and possible outages always stop. |

The old reviewer saw four recent requests and had no tools. It could miss the original request or assume a prerequisite had been checked. A matching Never ask could precede the name-based stop. An unclear reply, unavailable reviewer, limit, timeout or conflicting rule could all produce a card. The original events are required to distinguish them.

# Skydocked verification map

Start with [Launch and Doctor](../SKILL.md). Use a fresh demo context for each
path. Marlow has the sample chat. Sprocket has a pending approval.

- [Local work and Home sync](home-parity.md) covers the native boundary, two profiles, offline work and restart.
- [Chat](chat.md) covers sending a message and receiving a reply.
- [Approvals](approvals.md) covers decisions, keyboard use and reloads.
- [Permissions](permissions.md) covers review mode, rules, approval history and cloud controls.
- [Marketplace](marketplace.md) covers app suggestions, detail pages and catalog actions.
- [Search](search.md) covers matching text and jumping between conversations.
- [Export](export.md) checks downloaded files against the visible conversation.
- [Usage](usage.md) checks weekly tokens, day inspection and provider filtering.

These surfaces have specs but no map entry. Pass the spec name to the helper.

- Chat layout, calls, queue and quoted drafts: `chat-layout`, `voice-call`, `chat-follow-ups`, `draft-context`
- Sidebar, rooms and sections: `sidebar-drag`, `sidebar-avatars`, `rooms`
- Routines, memory, meetings and Vault: `routines`, `memory`, `meetings`, `vault`
- App sign-in and blocks for one Bot: `google`, `google-sharing`, `gmail`, `github`, `bot-apps`
- Onboarding, model picker, shortcuts and accessibility: `smoke`, `keyboard`, `desktop-shortcuts`, `a11y`

Run every listed entry point for the feature under review. Record missing seed
data as a failure in Gotchas. Report uncovered paths separately. Keep the trace
and log for each attempt, including failures.

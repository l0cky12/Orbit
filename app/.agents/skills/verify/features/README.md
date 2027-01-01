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
- [Usage](usage.md) checks weekly tokens, day inspection, provider filters, and limits for Bots and routines.

These surfaces have specs but no map entry. Pass the spec name to the helper.

- For chat layout, calls, the queue, and quoted drafts, run `chat-layout`, `voice-call`, `chat-follow-ups`, and `draft-context`.
- For the sidebar, rooms, and sections, run `sidebar-drag`, `sidebar-avatars`, and `rooms`.
- For routines, memory, meetings, and Vault, run `routines`, `memory`, `meetings`, and `vault`.
- For app sign-in and sharing, run `google`, `google-sharing`, `gmail`, and `github`.
- For one Bot's apps, rules, profile, and model, run `bot-settings`.
- For provider search, named accounts, and model selection, run `provider-directory` and `providers`.
- For the agent registry and custom commands, run `acp` and `acp-agent`.
- For setup and the displayed account name, run `onboarding` and `account-name`.
- For the model picker, shortcuts, and accessibility, run `smoke`, `keyboard`, `desktop-shortcuts`, and `a11y`.

Run every listed entry point for the feature under review. Record missing seed
data as a failure in Gotchas. Report uncovered paths separately. Keep the trace
and log for each attempt, including failures.

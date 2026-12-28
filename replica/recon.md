# Linux desktop observations · 2026-12-27

|Source|Use|
|---|---|
|[Installed app](file:///opt/Grok%20Bot/grok-bot) 1.11.2|Fresh profile S01–02, then normal launch with the existing sign-in. Inspected controls via AT-SPI and keys on X11.|
|[Desktop guide](https://docs.grok.com/grok-bot/chat-and-collaboration)|Supplementary bindings only. Installed behavior wins where they differ.|
|[Terms link](https://cursor.com/en-US/terms/grok-bot)|From the welcome screen. No reference code, network traces or bundled assets used.|
|[Skydocked baseline](https://github.com/l0cky12/grok-bot-clone/tree/594a94941dd25c5a2493ac9d2dc022ef5a2c5a45)|Tauri on a separate display, fresh HOME and agentd on port 0. Chromium tests use Skydocked's existing sample data. See [feature map](../docs/feature-map.md) for wider coverage.|

This is a partial inventory. No user messages, files, credentials or account screenshots are included. Opening a control does not establish its downstream behavior. The reference account was used for navigation only. No posting, external sign-in completion, invitations, billing, computer resets, device changes, recordings of personal material or access to vault contents. No exhaustive survey of nested menus, errors, enterprise features or provider-specific states.

## Surfaces observed

|ID|Reference entry and controls|Skydocked baseline and difference|
|---|---|---|
|S01|Launch signed out. Sign-in, terms, minimize, maximize, close. Settings and shortcuts did not open.|Welcome offers a provider, key, Home or offline demo. CLI states included signed out, unavailable version and missing executable.|
|S02|Sign-in opens a browser handoff with reopen, copy and cancel. Copy changes the label. Reopen stays pending. Escape and Cancel both return to S01.|Provider CLI has a pending state, open, copy, cancel, code and timeout paths in code. No external sign-in compared.|
|S03|Signed-in sidebar, compact toggle, search, creation, account, apps, invites, resize separator. Header has details and share. Chat log, composer menu with attachments and task teaching, dictation and voice chat.|Three panes, pinned and archived Bots, rooms, local tools. Fixed widths. No verified task teaching workflow.|
|S04|Ctrl+/ opens a dismissible keyboard list. See below.|Help has extra keyboard navigation but misses several working reference bindings.|
|S05|Ctrl+K or Ctrl+Shift+F opens search with a combobox, results and status. Ctrl+F in chat opens previous, next and close.|Palette and find already present. Search across remote accounts unverified.|
|S06|Ctrl+N opens name, 13 shape controls, 12 color controls, cancel and create. Ctrl+Shift+N opens recipient search, recipient list, composer and close.|Skydocked has its own avatar choices and a separate new-room form with a title and at least two Bots.|
|S07|Details exposes Activity, routines, hide suggestions, computer and voice. Manage has purpose, General with connectors, Knowledge with skills, add/manage, share, return.|Activity, Library, Browser, Manage and global skills. Bot-specific knowledge differences remain.|
|S08|Library search, all/pages/files, time groups, show more, sort by date, order, group and filter menu.|Skydocked also has media. File contents and Page comments were not exercised in the reference.|
|S09|Both Ctrl+Shift+W and Ctrl+Shift+M open the apps catalog. Plugin controls, apps/skills search, templates, recommendations, category filters and view all.|Skydocked catalog, skills, custom servers, connector settings. W did nothing. Connector sets differ.|
|S10|Account menu shows plan, upgrade, invite, mobile, changelog, support, settings, switch account, sign out.|Local account, providers, Home and cloud follow Skydocked's own model. No plan or platform equivalence inferred.|
|S11|Ctrl+, General has theme, accent, language, spelling, modified send, microphone, version copy, update check (unavailable on Linux) and hardware acceleration.|Skydocked adds density and wrapping. Spelling switch saved but textarea still reported true when off. Language and OS integration unverified.|
|S12|Account offers add, photo, switch, remove, sign out and connected accounts. Usage has weekly meter, reset, referrals, on-demand state, plan and source/Bot grouping.|Account and usage are service-specific. No changes made.|
|S13|Bot settings show timezone, import, messaging loading, cloud status and reset.|Skydocked separates Bot, Memory, Boxes, Voice and Providers. No remote reset attempted.|
|S14|Permissions loading resolves to review mode. Apps, local execution, network routing, passkeys, devices, rename, per-computer execution and data sharing.|Skydocked approval policies and devices have different trust boundaries. No permission changes tested.|
|S15|Vault has search, add and tabs for all, logins, payments, contact info and environment secrets. Invite is a separate settings action.|Skydocked has its own Vault, permission controls and transfer flows. No real records opened or invitations sent.|

## Reference keys and flows

- **F01** Launch → sign in (one click) → reopen or copy → Escape or cancel. No browser completion verified.
- **F02** Sidebar → Ctrl+1 → Ctrl+2 → Ctrl+[ → Ctrl+]. Heading returned to the first then second Bot. Ctrl+Tab held preserved the current heading and release changed it. Alt+Up/Down and Ctrl+1–9 are listed. Reverse cycling is documented. Ordering of longer cycles and cross-restart history are unknown.
- **F03** Select text → Ctrl+L. Listed, and with no selection focus moved to the prompt. Exact selected-text formatting unverified. Help also lists Ctrl+I, Ctrl+Alt+U, hold Ctrl+D, Enter and Shift+Enter. The guide adds Ctrl+Enter outside the composer. No reference message sent.
- **F04** Ctrl+B toggles the rail, Ctrl+Alt+B toggles details. Activity → Library → sort menu took two clicks with details open. Both pane edges expose resize controls. Exact limits and persistence unknown.
- **F05** Ctrl+Shift+M or W → catalog in one chord → Escape. Help labels W as Skills. Ctrl+Shift+N → recipients → close. Ctrl+Shift+, from the guide did not reliably open settings here.
- **F06** Ctrl+, → General → spelling. Inspected only on the reference. Ctrl+/ lists Ctrl+Shift+C for Page comments and Ctrl+plus/minus/0 and F11 for window controls. OS behavior unconfirmed.

Bot ID → draft, current visit, and ordered recent targets are working hypotheses based on F02–03. Pane width and spelling are local preferences in Skydocked. No inference about reference storage. Cross-device accounts, cloud execution and collaborative Pages need separate verification and product decisions.

# Google data review for Skydocked

Keep the OAuth project in Testing. The owner has verified the domain and saved the branding. Public verification still needs the evidence below. Google decides whether the app qualifies for verification. This review covers the built-in Desktop client. The separate Google-hosted MCP servers use a different client.

## What Google asks Skydocked to demonstrate

The [Google Workspace developer policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) requires an in-app explanation of the data, purpose and recipients immediately before affirmative consent. A Google grant allows API access. Approving a tool lets a Bot perform a particular action. Users also need to choose whether a model provider may receive the results.

The [restricted scope review](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) covers Gmail read and compose access and Drive metadata. Gmail summaries and drafting help users work with mail. Drive discovery lets users find existing files that Skydocked did not create. Explain why narrower scopes would prevent these tasks. Revisit whether a file picker could replace broad discovery before submission. Check the [actual scope list](../src/google/services.ts) against the project and the [release runbook](release-runbook.md#build-skydocked-with-google-sign-in).

**Public release review required.** This build enables sharing with listed AI providers by default, including for existing connections. It preserves explicit opt-outs. The default does not establish affirmative consent. Resolve this gap before distributing the built-in Google client publicly.

## What to put in Data Access

Compare each scope to the shipping client. A single app requests only its own permissions and identity. Google can include permissions it granted earlier. Connecting each of the nine apps uses 12 distinct scopes in all. The API scopes below have the prefix `https://www.googleapis.com/auth/`.

| Scope | User action and reason for access |
| --- | --- |
| `openid`, `email` | Identify the chosen account and show its address on approvals. |
| `gmail.readonly` | Search mail and read a message to summarize it. Metadata alone omits the body. |
| `gmail.compose` | Save a draft and send a message. Send-only access cannot save drafts. |
| `calendar.calendarlist.readonly` | Let the user choose among subscribed calendars. |
| `calendar.events` | Read, create, edit or delete an event on the selected calendar. |
| `drive.metadata.readonly` | Find existing files and Sites by name, including files the user has never opened in Skydocked. The Drive and Sites tools return metadata. |
| `spreadsheets` | Read cells, create sheets and write rows. |
| `documents` | Read a document, create one and append text. |
| `presentations` | Read a presentation, create one and add slides. |
| `tasks` | Find lists, read tasks and add or complete one. |
| `contacts.readonly` | Find a contact by name, phone or address without changing the address book. |

## Where the data goes

| Path | Data and recipient | Evidence to retain |
| --- | --- | --- |
| Google sign-in | The system browser opens Google. The daemon stores an account ID, address and service choices locally. Its keychain holds the refresh token. | Connect, restart, remove one service, then remove the last service. Confirm the local sign-in disappears and check access at Google. |
| Chat | A tool can return mail, file content, contacts, calendar events or tasks. The provider can also see account details in tool descriptions. | Inspect the full request at a recording provider. Include schemas and system text. Repeat after switching providers. |
| Chat history | Replay and summarization can include earlier Google results, even after disconnection. | Open an old chat after withdrawing permission. Force a summary and verify the recipient receives no Google content. |
| Gmail routines | A new message can supply addresses, subject, preview and labels while the user is away. | Deliver a fictional message. Inspect the routine input and the model request with sharing off and on. |
| Calendar and Tasks routines | A saved read can run against the daemon's default model. | Stop sharing with the default provider after saving a routine. Check that the run stops before reading Google. |
| Hosted speech | Read Aloud requests permission for the selected reply. Calls identify the playback provider before starting. | Cancel playback and verify the voice provider received no text. Compare with a locally installed voice. |
| Other copies | Memory, copied text, exports, backups and remote workspaces can carry content beyond the original chat. | Test each enabled route independently. Include [Skydocked Home](orbit-home.md) migration and remote storage in the assessment. |

## What the automated tests establish

The [sharing tests](../test/google-sharing.test.ts) use a simulated Google account and a local HTTP server that saves model requests. Run `npm test -- test/google-sharing.test.ts test/routine-suggestions.test.ts` with Node 24. The [interface tests](../e2e/google-sharing.spec.ts) run with `npm --prefix e2e test -- google-sharing.spec.ts` after installing the app and browser test dependencies.

| Scenario | Expected result |
| --- | --- |
| Connect Calendar and Gmail, then choose another provider | The recorder sees both tools and receives a fictional event without a separate grant. |
| Stop sharing during sign-in or fail to save a new grant | Signing in leaves sharing off. A failed grant cannot enable sharing in the running daemon. |
| Approve a recipient and replay a fictional Gmail result | The recorder sees the result. A recipient with sharing turned off receives no copy. |
| Stop sharing, restart, change the server or switch OpenCode services | Skydocked blocks protected history. Withdrawing permission during a CLI startup prevents the prompt from reaching the program. |
| Read saved facts, past summaries, transcripts or room messages | A provider with sharing off gets no Google text, including after a sender leaves the room or roster. |
| Move history to a running Skydocked Home | Protected chats and messages from removed Bots stay protected. Skydocked checks that the destination supports these protections before sending the workspace. |
| Run a Gmail trigger or a scheduled Google read without permission | The model receives no request containing the result. A scheduled read stops before it contacts Google. |

The daemon treats a chat as protected if the model saw Google tools with account details, even if the model never used a tool. On upgrade, Skydocked also protects older chats that might have received Google data through memory or a transcript. These checks can block a harmless continuation. Users can start a clean chat with sharing off.

The tests cover Skydocked’s built-in Google connectors. They cannot establish what a provider does after receipt or identify every copy a user or Bot makes in files, pages, skills, screenshots or notifications. Review these paths before public release.

## Public release checks

- Verify provider terms for each supported destination. Document retention, subprocessors, deletion, human access and training settings. A subscriber's permission cannot authorize training a shared model on Workspace data. Prevent delivery to unreviewed routes, including proxies and configurable command-line tools, before making a compliance claim.
- Confirm protection for data in transit and at rest. Check chat databases, saved memory, exported files, backups and remote hosts separately from token storage. Check how long copies last and how a user can remove them. Review the [removal instructions](install.md#remove-orbit) against every supported installation.
- Test indirect transfers. Include saved facts in another chat, shared Bot context, audio sent to a hosted speech service and data moved to another computer. Treat Google text as untrusted input. Test that instructions inside a document cannot authorize another action.
- Confirm the production OAuth client inventory, domain ownership, support address, developer contact and [privacy policy](https://www.skydocked.com/privacy). Update the public policy with the shipping controls for approving and withdrawing access. Publish an affirmative Limited Use statement only after validating it against the deployed configuration.
- Confirm the assessment scope with Google. Restricted data that passes through or resides on third-party servers can require an annual security assessment. Include hosted inference and Skydocked Home. Keep assessor evidence separate from application tests.

## Record the Google submission

Use a disposable account and fictional data. Record the shipping build in English. Sign in privately before recording. Exclude passwords, authorization codes, tokens and callback URLs.

1. Show the default sharing settings. Stop sharing with one provider, connect a Google app and verify that the provider stays blocked. Then connect the other eight apps one at a time. Show the real Google grant, app name and client ID in the address bar. Repeat for each production client.
2. Search for and read a fictional email. Save a draft and approve a send to the same test account. Show which details reach the model and which go to the mailbox.
3. Choose a calendar and create, edit and remove a guest-free event. Create and complete a task. Look up a fictional contact.
4. Find a file and a Site by metadata. Create and edit a document, spreadsheet and presentation. Read each change back.
5. Create and run two automations. Show a Gmail trigger and a saved Calendar or Tasks read. Identify where data travels at each step. Change providers, withdraw permission and show the recording provider's result.
6. Reopen the app, disconnect the test account and show how to remove saved data. Review the recording for private information before uploading an unlisted copy for Google.

A simulated recording can demonstrate Skydocked's controls. Google also requires real consent and use of each sensitive and restricted scope.

# Skydocked desktop verification

These recordings use disposable profiles, synthetic conversations and test credentials. Open a video and choose **View raw** if GitHub does not play it inline.

| Recording | What to look for | What was substituted |
|---|---|---|
| [Before](before.mp4) | Boxes and Vault return “No such Home endpoint” on the pre-#472 gateway | Simulated desktop selection, real private gateway |
| [Desktop](desktop.mp4) | Local launch, all eleven Settings pages, creating and locking a login, enrollment and chat transfer, two named providers, offline edits, a conflict, expiry, disconnect, reconnect and restart | Built desktop UI in Chromium, Tauri mock runtime with production commands, loopback model fixture, synthetic chat, voice and Cloud responses |
| [Second profile](laptop.mp4) | Importing the encrypted copy, editing offline, resolving a conflict after restart and losing access when revoked | Independent profile, native process and daemon, same substitutions as desktop. Idle periods coincide with work on the first device. |
| [Accounts](named-accounts.mp4), [local server](local-server.mp4), [picker](picker.mp4) | Provider search, named accounts, endpoint configuration and account-specific models | Simulated provider responses, no real subscriptions |
| [ACP command](acp-command-demo.mp4) | Reviewing a custom command and ordered arguments | Browser fixture |
| [Pi](acp-pi-loopback.mp4), [OpenCode](opencode-acp.mp4) | ACP conversations using real Linux programs | Inference runs against a local HTTP fixture. OpenCode shows native test output. |
| [Live Docker](docker-local.mp4) | Connect to a Linux host, manage a [running computer](docker-local.png), stop, start, delete and detach | Local API creation from an existing image. Setup with a fresh download timed out. Browser shell and model simulated. |
| [Host](boxes-simulated.mp4), [BYO](byo-boxes-simulated.mp4) | Box and cloud lifecycle in the browser | Simulated infrastructure with a disposable daemon, no live charges or host changes |

Compare [Boxes before](before-boxes.png) with [connected](desktop-connected-boxes.png) and [offline](desktop-offline-boxes.png). Compare [Vault before](before-vault.png) with [connected](desktop-connected-vault.png), [locked](desktop-locked.png) and [disconnected](desktop-disconnected-vault.png).

The two profiles use a real private Home server. Compare [desktop pending](desktop-pending.png) and [second device pending](laptop-pending.png) with [desktop reconciled](desktop-reconciled.png), [second device reconciled](laptop-reconciled.png), [expired](desktop-expired.png) and [restarted](desktop-restarted.png). The test expires synthetic grants while the test server is stopped. These checks cover five preferences and an explicit read-only chat copy. Active workspace replication remains outside the implemented protocol.

The main recordings show [two local accounts](desktop-accounts.png), [Work during the outage](desktop-offline-work.png) and [Work after restart](desktop-restarted-work.png). The two profiles also exercised a [conflict](laptop-conflict.png) and [resolution](desktop-resolved.png). After [revoking the second profile](laptop-revoked.png), the [first remained enrolled](desktop-still-connected.png). Only disposable device IDs appear in the recordings.

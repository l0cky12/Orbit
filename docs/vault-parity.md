# Vault storage and access

**Settings → Vault** uses the device daemon when using this computer, including with Home sync enabled. Home enrollment, a failed sync, switching Home accounts and disconnecting leave the same local profile in place. A Home account does not create a second OS user. People who need private Vaults on a shared computer should use separate OS accounts and separate profiles.

## Explicit remote sessions

Selecting a remote Home runtime opens a separate **Home Vault** on that server. Connecting sync alone never sends the local Vault there. The remote client first checks support, then requires a separate passphrase. An unavailable server or expired grant leaves the remote Vault closed. Return to this computer to use its existing Vault. Each store has its own lock and backup. A remote deletion affects every device using that server account.

Only use a server and operator you trust. That server receives the passphrase, item fields, import previews and backup operations over the authenticated connection and can read them during use. Keep local exports off the remote server unless you deliberately want to transfer them. The grant expires after 15 minutes and unlocking replaces the previous grant. Remote Bots have no access, including to login and contact metadata. The remote store rejects backups containing Bot forms. See [Home Vault security](../SECURITY.md#home-vault) for the grant, transport and recovery limits.

## What can see a local credential

| Boundary | Allowed operation | Remaining trust |
|---|---|---|
| Person using the main app | Add, update, search, remove, import, back up, restore, test a supported API key or request a current two-factor code | The app, daemon and OS handle plaintext. Protect the screen, clipboard, crash dumps and local daemon token. An authenticated daemon client has owner privileges. |
| Bot and model provider | List API key and form names, validated login hostnames, contact details and card metadata while unlocked. Request a form that the person fills in. | Metadata can identify people. The provider also receives what you put in chat. Keep secrets out of names, descriptions and messages. |
| Tool, shell, workspace file or MCP request chosen by a model | The engine refuses saved credential references, including under **Run everything**. A skill can store a reference literally. Calls from it go through the same checks. | The daemon never expands those tool arguments. Denial also applies to old instructions that relied on expansion. Keep the profile and backups outside workspaces and sandbox mounts. |
| API key test | The daemon sends the key in an HTTP header to a predefined HTTPS endpoint, refuses redirects and returns a status message. | The named provider receives the key. Unknown providers have no test. |
| Browser and selected Box | After approval, the browser can fill a separate **Website Login** on its exact HTTPS host and port. A selected remote Box receives that login for the call. | Trust the Box, its administrator, the browser and the destination site. Page content can reveal account information. A signed-in session can act as that account. |
| Owner-configured MCP process | A local configuration can give a trusted server an API key through an environment variable. Login, form and card fields cannot be resolved this way. | The server and any processes inheriting its environment can read it. Use a narrowly scoped key. Never grant it to an untrusted command. |
| Home, another device or another tenant | No Vault fields, key material, Website Logins, lock marker or backup are in the sync contract. | No Home recovery or remote erasure. A manual transfer creates an independent copy. |

The login list shown to Bots contains at most a validated hostname from an HTTP, HTTPS or bare domain address. Credentials in the URL, port, path, query and fragment stay out of the list and its search index. Unsupported or malformed addresses are omitted. The owner still sees the original address in Settings. Imported login titles may come from a username or an unsupported URL. A later edit cannot establish where a stored title or identifier originally came from. Skydocked excludes all login titles and derived identifiers from new prompts, tool results, searches and redaction labels, including for existing entries. Stored identifiers remain reserved, and earlier chat history is unchanged.

Cards can be stored and edited. Skydocked has no trusted payment processor for spending from a saved card. Provider accounts, cloud tokens and existing browser cookies use separate stores. The Vault lock does not disable those accounts.

## Lock and redaction

**Lock Vault** creates a private marker in the local profile. Entry operations, imports, backups, form saves, Website Logins and new MCP key lookups pause until **Unlock Vault** reopens the encrypted file with the device key. A failed unlock preserves the marker. Locking and unlocking are serialized with Vault writes. The daemon logs lock transitions and code requests without recording values. Key checks and configured MCP key access update the entry's last-use metadata. The owner can alter this history.

The lock pauses access in the app. Anyone with control of the app and access to the device key can unlock it. It does not erase memory, cancel work in flight, revoke a key already passed to a process, or end browser sessions. Stop the process, sign out of the site or revoke the key at the provider when required.

The daemon still reads local entries for redaction while access is paused. A locked OS keyring or an unreadable encrypted file can block chats because the daemon cannot safely redact values it cannot read. Short or common values and arbitrary transformations cannot reliably be redacted. Never use redaction as the only protection.

An unsandboxed agent, an MCP server or any other program with the owner's full OS privileges may reach profile files, keyring access or the daemon token. The application cannot isolate itself from that authority. Run only trusted programs as the profile owner. Use a separate OS account or isolated machine for untrusted software. A stronger boundary would require a credential service outside that account with independent authorization and tightly scoped operations.

## Storage, upgrade and recovery

The existing profile keeps its identifiers and encrypted files. Node's authenticated AES-256-GCM implementation protects `vault.enc`. The key is scoped to the profile in the desktop Secret Service where configured. Windows protects the fallback key through its private storage helper. On Linux the encrypted-file fallback places the key alongside the keychain. A copy of that entire directory can expose its contents. Protect the full profile and device backups accordingly.

On startup, eligible legacy API keys in `secrets.json` move only after the daemon verifies the persisted values. A conflicting value stays in the original file. A manual lock defers this move until an unlocked restart. Existing keychain forms migrate after verification. Keep the original profile and keyring together. A separate Website Login stays in the keychain. Model and speech credentials stay in their separate provider store.

1. Before moving devices, use **Vault tools → Back up** with a strong, unique passphrase. Keep the passphrase separately. The existing backup uses scrypt and AES-256-GCM. Website Logins and retired form values are excluded.
2. Use **Restore** in the destination profile. The daemon checks the passphrase and encrypted contents, adds missing entries and retains the newer version by timestamp for matches. Back up both profiles before merging. A manual restore can bring a previously deleted entry back. Repeat restores of the same unchanged data do not create duplicates.
3. If a file fails to open, stop the daemon and preserve the full profile. First recover the original OS account, keyring and intact encrypted file. If they cannot be recovered, restore a verified passphrase backup into a fresh profile. Reconnect Website Logins and providers separately.
4. Review older skills and routines that expected a tool to receive a secret. Use an approved website sign-in, a supported provider integration or an explicitly trusted MCP server. Existing saved data and skill text stay in place.

Automatic Vault sync is disabled. Enabling it would require independently verified device enrollment, end-to-end key distribution, revocation and rotation, a recovery procedure, and a conflict and deletion policy. Removing a device from Home cannot revoke an offline copy. Rotate any affected credentials with their issuers.

## Repeat the checks

Use Node 24, the repository build and a disposable test profile. The browser checks require a sandboxed Chromium binary. The live Vault flow uses a fake model, synthetic inputs and separate local daemon profiles. Provider probes in unit tests use controlled responses. These checks do not prove isolation from a compromised operating system.

```sh
npx vitest run test/{vault,vault-form,vault-transfer,secret-redaction,security-findings,tool-policy,approval-gate}.test.ts --maxWorkers=1 --maxConcurrency=2
npx vitest run test/home-gateway.test.ts -t "keeps Home Vault separate" --maxWorkers=1
node --test app/test/vault.test.mjs
SKYDOCKED_CHROME_SANDBOX=1 npm run verify:live -- vault
```

For a real browser against the local test site, set `SKYDOCKED_CHROMIUM` to the browser executable and run `npx vitest run test/browser-person.test.ts -t "fill in the page after approval"`. Do not publish screenshots containing codes, backup contents or credentials.

# Custom ACP agents on this computer

The pre-Home baseline at `0e11df14` had no custom Agent Client Protocol (ACP) integration. The Linux adapter appeared in `ed3e9280` and gained additional sandbox protections in `9125bee1`. At `d70f7484`, the local form split arguments on whitespace. It could add and remove a program, but lacked reviewable registry imports, editing, a connection test and a disable switch. Selecting Home replaced the daemon target. The Home gateway deliberately excluded custom agent management.

Sync enrollment now keeps the desktop connected to its own daemon. The daemon owns the catalog, installation, sign-in, model selection and chat. An existing remote workspace still uses the restricted gateway. No Home endpoint accepts custom programs. A second device needs its own installation, authorization and account.

## Set up an agent

Open **Settings → Providers → Add your own agent**. Search the bundled list, open a JSON registry from disk, or enter a full program path or a versioned npm package. Imported sources last for the current visit. A supported registry record looks like this.

```json
{"agents":[{"name":"Example","distribution":{"npx":{"package":"@example/demo@1.0.0","args":["--acp","two words"]}}}]}
```

The example is synthetic. Files are limited to 2 MB and 5,000 entries. The importer ignores unsupported entries, including binaries, floating versions and environment overrides. Importing only fills out the form after **Review**. Check the source, package and each argument. The package manager runs with lifecycle scripts disabled. Installation requires the separate install action. A pinned version provides no guarantee of publisher identity or package safety.

Local programs, edits and imported commands require a trust confirmation. A trusted program may start during provider discovery. **Test connection** opens an ACP v1 session and reports the number of model choices and image support. A successful handshake does not establish paid access. Disable an idle agent to stop discovery and new runs. To change a command that already has an account, add a separate agent or explicitly remove the old account first. A package change gets its own installation directory so the old package's dependencies cannot satisfy a new installation. Existing installations keep their original directory until changed. The daemon reads the previous catalog’s `folder` field as `directory` and retains its environment preferences, account identifier and disabled state.

## Boundaries

- Execution requires Linux and working Bubblewrap. Each invocation gets an empty working directory, a read-only program tree, system files, network access and the selected account's profile. Choose a dedicated program directory. Arguments are passed verbatim as an array. An explicitly selected interpreter can still interpret its own arguments.
- Advanced settings can name one subdirectory inside that workspace and set ordinary values for `ACP_REGION`, `ACP_MODEL`, `LANG`, `TZ` and `NO_COLOR`. Keep credentials out of paths, arguments and those plain-text fields.
- The API key field names a variable. The value comes from the selected provider account. The trusted process can read and send that key. Never give a key to an untrusted program. This integration provides no access to Vault references. ACP filesystem, terminal and autonomous tool requests are refused.
- The catalog, program paths, account profiles, API keys and execution approvals stay local. A Box assignment for Bot tools does not relocate the ACP subprocess.

## Evidence

| Check | Result and scope |
| --- | --- |
| `npm test -- test/acp-agents.test.ts` | Integration verified. 34 tests, including a real local daemon and sandbox with a scripted ACP process. Covers argument boundaries, account isolation, disabled state across restart and stale package rejection. |
| `node --test app/test/acp-registry.test.mjs` | Parser verified with synthetic registry entries. |
| `app/.agents/skills/verify/run acp` and `app/.agents/skills/verify/run acp-agent` | Three simulated browser tests cover a 1,000-entry registry, keyboard focus, consent, ordered inputs, edit, disable, enable, removal and legacy private Home installation restrictions. The demo refuses command execution. |
| [Pi browser verification](home-acp.md#reproduce-the-integration-check) | Integration verified. Pi and agentd completed a chat turn, restarted and completed another turn in the same conversation. The desktop bridge and loopback model were simulated. |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked --test agentd custom_acp_stays_local` | Integration verified on Linux after building agentd. The real native client and daemon complete ACP turns before enrollment, during sync, after restarting and after disconnect. The Home endpoint and ACP model are test fixtures. |

The opt-in `scripts/verify/acp-opencode.sh` downloads a pinned OpenCode package and checks its digest. The real OpenCode ACP process talks to a simulated inference service on an isolated loopback network. One conversation retained its history through enrollment and disconnect in two runs. Live third-party authentication and a commercial model response remain unverified.

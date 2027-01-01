# Using a coding agent with Skydocked

In **Settings → Providers**, search for **ACP** to browse the catalog that the daemon offers. The bundled versions come from [the ACP registry](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json) and are pinned in [agents.json](../src/acp/agents.json). Choose a provider to see the program and install it. Some providers require an account.

| Where the daemon runs | Catalog | Custom agents |
|---|---|---|
| Local Linux with working bubblewrap, with or without Home sync | Install and sign in on this computer | Add, edit, test, disable and remove on this computer |
| Legacy private Linux Home workspace with the owner's CLI opt-in | Install pinned agents on the server and use supported remote authentication | Remote devices cannot choose server executables or manage custom commands |
| Legacy private Home workspace without CLI opt-in | Account and installation changes restricted | Unavailable |
| Legacy managed Home workspace | The managed box lacks the required sandbox | Unavailable |
| Other operating systems | No Linux sandbox | Unavailable |

Connecting Home for synchronization keeps commands on this computer. Agent definitions and credentials stay on this device. Only a legacy remote workspace runs its agents on the server. See [ACP parity and verification](acp-parity.md).

## Add an agent

1. Choose **Add your own agent**. Enter a name and either an absolute program path or a package with an exact version, such as `my-agent@1.2.3`. For an executable, put only the program and its dependencies in a dedicated directory.
2. Alternatively, open **Search the ACP registry** and select an ACP registry JSON file. Skydocked reads this snapshot on the device. It shows compatible `distribution.npx.package` entries with pinned versions and no preset environment. Search by name or package and select a result to fill the form. The file and the list are not saved. Skydocked does not follow download URLs or install anything when you select a result.
3. Review every argument. One field is one argument, including spaces or an empty string. Skydocked passes the array directly to the executable. A program that interprets its own arguments can still execute code.
4. Under **Advanced settings**, choose a temporary subfolder inside the sandbox and non-secret environment preferences. The accent color is optional. For a key, enter the expected environment variable **name** and use **Add API key** after installation. Never put credentials in paths or arguments. Configuration is stored as ordinary private JSON and appears in the local interface.
5. Confirm that you trust the program and choose **Add agent** to authorize future starts, including discovery when Providers opens. For a package choose **Install** separately. **Test connection** requests a new handshake and session. An installed program can still need sign-in or return no models. Only a completed chat verifies a model request.
6. Wait for running requests to finish before disabling or editing. Remove saved accounts before changing the program so the new executable cannot inherit the previous program's credentials. A disabled agent stays disabled across edits. Removal deletes its managed installation and accounts but keeps an external executable.

Bundled and custom ACP agents run with a clean environment. They do not inherit the daemon’s proxy or CA certificate variables. On networks that require those variables, connection tests and sign-in may fail.

An agent sees its program directory, temporary workspace, its own account profile and network. It receives only its designated account key, if configured. Trust that program with the key and chat. It can transmit both. Skydocked gives ACP no Vault references, file or terminal capabilities and stops an agent that reports its own tool call. The working folder is disposable and cannot mount the desktop workspace.

## Reproduce the integration check

Run on Linux with Node 24, Chrome, bubblewrap and the normal repository build prerequisites. The two packages match the Pi entry in the catalog. Use a new, dedicated prefix with no unrelated programs or private files. The test temporarily adds a configuration entry point there and mounts its node_modules folder read-only for Pi.

```sh
npm ci && npm run build
npm --prefix app ci && npm --prefix app run build
npm --prefix e2e ci
npx vitest run test/acp-agents.test.ts
(cd app && node --test test/acp-registry.test.mjs)
prefix="$(mktemp -d)"
npm install --prefix "$prefix" --ignore-scripts --no-audit --no-fund pi-acp@0.0.36 @earendil-works/pi-coding-agent@1.12.0
node scripts/verify-acp.mjs "$prefix"
```

The browser drives the built interface through the verification harness's simulated desktop bridge. The daemon, sandbox, Pi executable and ACP adapter are real. A loopback HTTP server simulates the model and checks the selected model and prompt. The test requires a completed response, restarts the daemon, reloads the application and repeats the turn. Screenshots and a WebM recording go to `artifacts/acp-demo/`. Keep the logs and raw session events private. Remove the temporary npm prefix when done.

This check does not verify a paid model, a native desktop binary, or a remote deployment.

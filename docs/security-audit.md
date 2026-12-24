# Security audit before v1

This audit looked for ways that Orbit can leak a secret, accept a request that is not from its own app, run a tool the user did not allow, or escape its sandbox.
It covers the code on `main` at `98a7417`, which includes PR #23 and PR #24. File and line numbers are from that commit, also for the fixed findings.
The states were checked again on `main` at `95c658f`, which includes PR #47. [Changes since the audit](#changes-since-the-audit) lists new code that this audit does not cover.

## Summary

There is no Critical finding. There are two High, two Medium and eight Low findings.
M2 and L4 were fixed with this report in PR #29. PR #44 fixed H1 and L7 later, and L1 in part. PR #46 fixed H2 in part. Open pull requests address the rest of H2, L5, L6 and L8. M1, L2 and L3 are open.

High means that an attacker gets out of the sandbox or takes control of `agentd`. Medium means the same, but only with a special setup or a further step by the user.
Low means that a limit is missing, or that a value leaks only after an unusual choice by the user or the model.

Fix these two before v1:

- H2: `agentctl` sends the daemon token to any program that listens on the old port of `agentd`. Orbit no longer does.
- M1: a command inside the sandbox can plant a program that later runs outside it as an MCP server.

"Fixed" means that the fix is on `main`. "In review" means that it is in an open pull request, so `main` still has the problem.

| Id | Severity | Finding | Place | Checked by | State |
|---|---|---|---|---|---|
| H1 | High | The sandbox shares the network of the computer | `src/sandbox.ts:19` | Regression test | Fixed (PR #44) |
| H2 | High | The daemon token goes to any program on the old port | `src-tauri/src/agentd.rs:253`, `src/client.ts:50` | Regression test for Orbit, reproduction for `agentctl` | Orbit: fixed (PR #46). `agentctl`: in review (PR #49) |
| M1 | Medium | MCP servers start in a folder that commands can write to | `src/mcp.ts:156` | Reproduction | Open |
| M2 | Medium | The approval card hid part of a call | `app/src/native/events.ts:54`, `:131` | Regression test | Fixed (PR #29) |
| L1 | Low | A secret in command arguments is in the process list | `src/process.ts:87` | Reproduction | Fixed in part (PR #44) |
| L2 | Low | An existing home folder keeps loose permissions | `src/config.ts:94` | Reproduction | Open |
| L3 | Low | A provider address can use `http://` on a remote host | `src/config.ts:22`, `:39` | Reproduction | Open |
| L4 | Low | The Anthropic client followed redirects | `src/anthropic.ts:49` | Regression test | Fixed (PR #29) |
| L5 | Low | The window rules leave small gaps | `src-tauri/tauri.conf.json:16`, `src-tauri/src/windows.rs:20` | Reading | In review, in part (PR #53) |
| L6 | Low | A Codex tool call is noticed only after it ran | `src/codex-cli.ts:63` | Reading | In review (PR #53) |
| L7 | Low | The sandbox has no memory or process limit | `src/sandbox.ts:19` | Regression test | Fixed (PR #44) |
| L8 | Low | The Arch package ships a Node version without security fixes | `packaging/arch/PKGBUILD:13` | Reading | In review (PR #38) |

## How to repeat the checks

The checks use fake keys, a throwaway `AGENTD_HOME`, and servers on this computer only. Use Node 20 and install `bubblewrap` first.

The tests for open findings pass while the finding is open. They do not run in CI, so a later fix does not break the build.

```sh
npm ci && npm run build
SECURITY_REPRO=1 npx vitest run test/security-findings.test.ts --reporter=verbose

npm --prefix app ci && npm --prefix app run build
(cd src-tauri && cargo test --locked --test security -- --ignored)
```

The last command still passes after PR #46, although Orbit is fixed. Its fake daemon runs as your own user, and the fix refuses only other users.

The tests for the fixes must always pass. `npm test` runs the first line. The second line belongs to the app.
The third line checks the Orbit part of H2. It runs the fake daemon as the user `nobody` through `sudo -n`, and skips the check when that is not possible. CI never skips it.

```sh
npx vitest run test/security-anthropic-redirect.test.ts test/security-findings.test.ts test/sandbox.test.ts
node --test app/test/security.test.mjs
(cd src-tauri && cargo test --locked --test agentd a_fake_daemon)
```

## High

### H1: The sandbox shares the network of the computer (fixed)

**Place:** `src/sandbox.ts:19`. The `bwrap` options had no `--unshare-net`.

**Impact:** A command that the user approved could reach every service that listens on this computer, the local network and the internet.
`docs/design.md` accepts that risk. It does not mention that the shared network also exposes abstract Unix sockets, and an X server listens on one.
Debian allows every program of the same user to connect to the X server (`/etc/X11/Xsession.d/35x11-common_xhost-local`).
On such a desktop, a sandboxed command could connect to the X server. The server offers the XTEST extension, which can type into other windows, including a terminal outside the sandbox.

**How it was checked:** Two tests named `H1` try to connect from inside the sandbox to an abstract socket and to a loopback port of the host.
During the audit, the commands below set a property on a throwaway X server from inside the sandbox. The audit did not type into a window.

```sh
export AGENTD_HOME="$(mktemp -d)" DISPLAY=:97 XAUTHORITY="$(mktemp)"
xauth -q add "$DISPLAY" . "$(mcookie)"
Xvfb "$DISPLAY" -noreset -auth "$XAUTHORITY" & sleep 1
xhost "+si:localuser:$(id -un)"
printf '{"port":0,"provider":{"kind":"fake"}}' > "$AGENTD_HOME/config.json"
node dist/main.js & sleep 1
S="$(node dist/cli.js new)"
node dist/cli.js send "$S" 'call run_command {"program":"xprop","args":["-root","-f","ORBIT_AUDIT","8s","-set","ORBIT_AUDIT","set from the sandbox"],"env":{"DISPLAY":":97"}}'
node dist/cli.js approve "$S" "$(node dist/cli.js approvals | grep -o 'fake_[0-9a-f]*')"
xprop -root ORBIT_AUDIT
xdpyinfo | grep XTEST
kill %1 %2
```

The host then printed `ORBIT_AUDIT(STRING) = "set from the sandbox"` and `XTEST`. Without the `xhost` line, which does what Debian does at login, the X server refused the command.

**Fix (PR #44):** `bwrap` now gets `--unshare-net`, so a command has a network of its own with only a loopback device. Both tests fail without that option.
This removes a feature: a command that needs the network, such as an `npm install` that downloads packages or a `git fetch` from a server, no longer works inside `run_command`.

The `Sandbox` type has a `network` option that shares the network again. It is off by default, and no tool sets it yet.
Before a tool does, show it on the approval card. A command with this option has the problem described here again, so it also needs a network of its own, for example through `pasta`.

### H2: The daemon token goes to any program on the old port (fixed in Orbit)

**Place:** `probe` in `src-tauri/src/agentd.rs:253`, `ApiClient` in `src/client.ts:50`, and `writeEndpoint` in `src/config.ts:142`.

**Impact at the audited commit:** `endpoint.json` stays on disk after `agentd` stops, and the default port is always 7717.
Another user of the same computer can listen on that port while `agentd` is not running. When Orbit starts, it sends the token there before it starts its own daemon.
The token never changes, so that user can keep it and use it when the real daemon runs again. The token gives access to every conversation and can approve any call.
Orbit also shows the fake daemon as connected. An API key that the user saves then goes to the fake daemon.
An attacker needs an account on the same computer, so a computer with one user is not affected.

**How it was checked:** The test named `H2` in `test/security-findings.test.ts` covers `agentctl`. The test in `src-tauri/tests/security.rs` covers Orbit, and shows that both the token and a new API key arrive at the fake daemon.

**Fix so far (PR #46):** Before each request, Orbit reads the owners of the port from `/proc/net/tcp`. It sends the token only if the same user listens there and no other user holds a socket on that address. Two tests in `src-tauri/tests/agentd.rs` run a fake daemon as another user. It gets neither the token nor a new API key.

**Still open:** `agentctl` sends the token without a check. The test named `H2` still passes, which shows the problem.
PR #49 is in review. It makes `agentctl` ask for a proof like the one below before it sends the token. The proof needs a new route, `GET /identity`, that `agentd` on `main` does not have. PR #49 does not add it, so the route must land first. Otherwise `agentctl` refuses to talk to `agentd`.

**Recommended fix for the rest:** Listen on a Unix socket inside the daemon home with mode 0600 instead of a TCP port. Another user can then neither open the socket nor take its place.
If the TCP port must stay, make the daemon prove itself before the client sends the token:

1. The client sends a random number to a new route that needs no token.
2. The daemon answers with an HMAC-SHA256 of that number and its port, with the token as the key.
3. The client checks the answer, and sends the token only if it is right.

Also delete `endpoint.json` when the daemon stops. That alone is not enough, because a crash leaves the file behind.

## Medium

### M1: MCP servers start in a folder that commands can write to

**Place:** `src/mcp.ts:156`, which sets `cwd: this.#config.workspace`.

**Impact:** An MCP server runs as the user, outside the sandbox. It starts in the workspace, the one folder that a sandboxed command can write to.
`npx` looks in `node_modules` of its start folder before it downloads anything. A command can leave a package there, and it runs outside the sandbox the next time the server starts.
The example in `docs/reference.md:54` uses `npx`, so this affects a user who follows the documentation.
The user has to approve the command that writes the file, but nothing on the card says that the file will later run outside the sandbox.
`docs/design.md:70` mentions that a file can change how a server starts. It does not say that this is a way out of the sandbox.

The connectors that PR #42 added start in the daemon home instead, where commands cannot write (`#openStdio` in `src/mcp/connectors.ts`). The finding stays open for servers in `mcpServers`.

**How it was checked:** The test named `M1` plants a program from inside the sandbox, restarts the daemon, and finds a file that the program wrote outside the workspace.
The documented form `npx -y <package>@<version> .` also ran a planted package, with npm offline and an empty cache.

**Recommended fix:** Start MCP servers in a folder that commands cannot write to:

```diff
-      cwd: this.#config.workspace,
+      cwd: this.#config.home,
```

With this line the `M1` test fails as it should. One existing test needs a change with it: `stops at once while an MCP server keeps it waiting for a tool list` in `test/daemon.test.ts` expects the server to write to the workspace.
The example in `docs/reference.md` must then name the full path of the workspace instead of `.`.

### M2: The approval card hid part of a call (fixed)

**Place:** `describe` in `app/src/native/events.ts:54`, and the approval item at line 131.

**Impact:** The card showed only the program and its arguments. The environment, the start folder, the content of a file and the fact to remember were behind a closed "Details" button.
A harmless `git status` could carry an `LD_PRELOAD` that the user never saw.
The card also printed invisible and right-to-left characters as they are, so a command could look different from what runs. `agentctl` already prints these characters as codes.

**How it was checked:** Both tests in `app/test/security.test.mjs` fail on `main` and pass with the fix.

**Fix (PR #29):** The card now opens with the whole input in view, and prints such characters as codes such as `\u202e`. The user can still close the details.
Two limits remain, and `agentctl` has them too. Blank characters such as U+3164 are not printed as codes. Joined emoji and some Arabic, Persian and Hebrew text show codes between the letters.

## Low

### L1: A secret in command arguments is in the process list (fixed in part)

**Place:** `src/process.ts:87`. The arguments of a command went on the command line of `bwrap`.

**Impact:** If the model puts `{{secret:NAME}}` in `args`, every user of the computer can read the value while the command runs. A secret in `env` stays off every command line, because it reaches the sandbox through a pipe. The program still receives it and can print it. The tool description asks the model to use `env`, but nothing enforces it.

**How it was checked:** One test named `L1` checks that the fake value is not on the command line of the processes that start the command. It always runs.
The other test named `L1` is for the open part. It finds the value in `/proc/<pid>/cmdline` of the program itself, which all users can read.

**Fix so far (PR #44):** The program and its arguments now reach a shell inside the sandbox through a pipe, and the shell replaces itself with the program. They are no longer on the command line of `bwrap` or `systemd-run`, so systemd does not write them to its journal when it starts the scope. The shell gets the command only after it reports that the sandbox is ready, so nothing runs if `agentd` ends before that.

**Still open:** A program receives its arguments on its own command line, and Linux shows that to all users. A tool that records process command lines, such as an audit log, can also save it. No change to the sandbox can hide it.

**Recommended fix for the rest:** In `src/tools.ts`, refuse a `run_command` call that has a secret placeholder in `program` or `args`, and tell the model to use `env`.

### L2: An existing home folder keeps loose permissions

**Place:** `src/config.ts:94`. `mkdirSync` sets mode 0700 only on a folder that it creates.

**Impact:** If `~/.agentd` already exists with mode 0755, other users can list it and read `config.json` and the workspace. The token, `secrets.json` and the database have mode 0600, so they stay private.

**How it was checked:** The test named `L2` starts the daemon in a folder with mode 0755. The mode does not change.

**Recommended fix:** Call `chmodSync(home, 0o700)` after `mkdirSync`.

### L3: A provider address can use `http://` on a remote host

**Place:** `ApiBase` in `src/config.ts:22`, and the Anthropic `baseURL` in line 39, which accepts any URL.

**Impact:** With such an address, the API key and the conversation cross the network without encryption. The user has to write this address in `config.json`.

**How it was checked:** The test named `L3` loads a config with a remote `http://` address. It makes no connection.

**Recommended fix:** Accept `http://` only for `localhost`, `127.0.0.1` and `[::1]`, and use `ApiBase` for Anthropic too. A user with a model server on the local network then needs a setting that allows it by name.

### L4: The Anthropic client followed redirects (fixed)

**Place:** `src/anthropic.ts:49`.

**Impact:** If the configured server answered with a redirect, the client sent the whole conversation to the new address. The API key was not sent there, because `fetch` removes it when the address changes. The OpenAI and Gemini clients already refuse redirects.

**How it was checked:** `test/security-anthropic-redirect.test.ts` fails on `main`, where the second server receives the message. It passes with the fix.

**Fix (PR #29):** The client now uses `redirect: 'manual'`, and the turn fails with the status 307.

### L5: The window rules leave small gaps

**Place:** `src-tauri/tauri.conf.json:16` and `src-tauri/src/windows.rs:20`.

**Impact:** The content security policy has no `form-action` and no `base-uri`, and neither falls back to `default-src`.
Any navigation to a web address opens the browser, even when the user did not click. If a script ever ran in the window, it could send data out this way. The audit found no way to run one.
A link in a message can also show one address and open another (`app/src/components/markdown.ts:30`).

**How it was checked:** By reading the code.

**Recommended fix:** Add `"form-action": "'none'"` and `"base-uri": "'none'"` to the policy. Show the real address of a link when its label is different.

**In review (PR #53):** The window opens the browser only for a new window, which WebKit allows only after a user action, and only for plain web links. The pull request does not change the policy or the way a link is shown, so those parts stay open after it merges.

### L6: A Codex tool call is noticed only after it ran

**Place:** `src/codex-cli.ts:63`.

**Impact:** `agentd` turns off the tools of Codex one by one, by name (lines 6 to 15). A later Codex version can add a tool that is not on the list. `agentd` then fails the turn, but the tool already ran without approval. The permission profile that `agentd` passes to Codex still limits its file access.

**How it was checked:** By reading the code. A test would need a real account.

**Recommended fix:** Refuse Codex versions that were not tested with this list, or run Codex inside `bwrap` with only its own login folder.

**In review (PR #53):** `agentd` asks for the version before each turn, and refuses every version that is not on a list of tested ones.

### L7: The sandbox has no memory or process limit (fixed)

**Place:** `src/sandbox.ts:19`.

**Impact:** An approved command could use all memory, or start processes until the computer stopped responding. It has a time limit, and `agentd` ends all its processes afterwards.

**How it was checked:** By reading the code during the audit. The tests in `test/sandbox.test.ts` now read the limits of a running command from systemd.

**Fix (PR #44):** `bwrap` now starts through `systemd-run --user --scope`. A command can use half of the memory of the computer, no swap, and 1024 processes and threads.
Without a systemd user session, for example in a container, or when systemd does not start the scope within five seconds, a command still runs in the sandbox but has no such limits. `agentd` does not report this.

### L8: The Arch package ships a Node version without security fixes

**Place:** `packaging/arch/PKGBUILD:13`, and `engines` in `package.json:8`.

**Impact:** The package contains Node 20, which no longer gets security fixes. `docs/install.md` says so. A flaw in its HTTP or TLS code stays open in `agentd`.

**How it was checked:** By reading the code and `docs/install.md`. The audit did not look for a specific flaw.

**Recommended fix:** Move to a supported Node version before v1.

**In review (PR #38):** The pull request moves the packages, `engines` and CI to Node 24.

## Results by area

### 1. Tauri commands and windows

Finding: L5.

Sound, by reading the code:

- `build.rs` declares the same 31 commands that `commands.rs` handles.
- Each capability names one window and allows only local pages. The quick chat window cannot save a key, sign in, change a routine, or delete anything.
- The page can load only its own scripts. The window drops every address that is not `http` or `https`.
- Ids from the page are escaped before they go into a daemon path, so an id cannot name another route.
- Names of saved documents are checked before they become file names.
- A desktop notification cannot approve a call.

### 2. The local HTTP server of agentd

Finding: H2.

Sound, checked with `curl` against a running daemon:

| Request | Answer |
|---|---|
| No token, or a wrong token | 401, also for the health check and the event stream |
| Right token, `Host` of another site (DNS rebinding) | 401 |
| Form post from another site | 401 |
| CORS preflight | 401, with no CORS headers |
| Body over 1 MiB | 413 |

The server listens on `127.0.0.1` only. It compares the token in constant time (`src/http.ts:288`).
It does not check `Origin`. That is not a finding, because a web page does not have the token and a browser never adds it by itself.

### 3. Secrets

Findings: H2, L1, L2, L3 and L4.

Sound:

- `secrets.json`, `token`, `endpoint.json` and the database have mode 0600. A new daemon home has mode 0700. Checked on a running daemon.
- The daemon refuses to start when other users can read `secrets.json` or `token`.
- A fake API key did not appear in the log or in the answer of `/v1/providers`. The token did not appear in the log.
- Known secrets are removed from events before they are saved, and again when they are loaded. `test/secret-redaction.test.ts` covers this. `docs/design.md` lists the forms that it cannot find.
- The key dialog sends a key once and gets back only its name and state.
- Errors from the daemon client in Orbit do not contain the token.

### 4. Sandbox

Findings: H1, M1 and L7.

Sound, by reading the code and the existing sandbox tests:

- A command can change only the workspace. System folders are read-only, and the home folder is empty. `/tmp` is empty at the start, and what a command writes there is gone when it ends.
- The daemon home, its token and other files of the user are not visible.
- A command has no capabilities, sees only its own processes, and has a session of its own, so it cannot type into the terminal of the daemon.
- The environment of the daemon does not reach a command.
- The file tools do not follow a link out of the workspace.

### 5. Tools and approvals

Findings: M2 and L6.

Sound, by reading the code and the existing tests:

- `write_file`, `run_command`, `memory_write`, `memory_forget` and every MCP tool that is not in `safeTools` ask first. A call that uses a secret always asks.
- A routine run uses the same approval path as a chat. It cannot approve its own calls.
- A decision counts once. A second, different decision gets an error.
- After a crash, an approved call does not run again.
- A tool that needs approval now, but did not when the model asked, is refused.
- Stop ends the turn and everything that a command started.
- No keyboard shortcut approves a call.

### 6. MCP and OAuth

Finding: M1.

OAuth: not covered. At the audited commit, `main` started MCP servers as local programs only, and had no OAuth code.
PR #42 has since added servers over HTTP, OAuth sign-in and a redirect handler. This report does not cover them, so audit them before v1.

Sound: an MCP server gets only the environment that the config gives it. Secrets in that environment come from `secrets.json` and are removed from its output.

## Changes since the audit

These changes landed on `main` after the audited commit. Only the states above were checked again. The new code was not audited.

| PR | Change | What to know |
|---|---|---|
| #28 | Conversation export | The window can open `blob:` pages now. The check that [the next section](#branches-that-were-compared) asks for is not recorded here. |
| #36, #40, #47 | Three Cloudflare Workers for updates, OAuth sign-in and telemetry | The repository does not deploy them, and Orbit does not use them yet. Audit each one before its first deploy. |
| #42 | MCP connectors | Adds servers over HTTP, OAuth and routes in `agentd`. Audit it before v1. |
| #45 | Keychain adapter | `src/keychain.ts` exists, but nothing uses it. Keys stay unencrypted in `secrets.json`. |

## Branches that were compared

This section describes the branches at the time of the audit.

- PR #23 and PR #24 are part of `main` now, and are covered above.
- `feat/conversation-export` (PR #28) also lets the window open `blob:` pages. Such a page has the same origin as the app. Check that no text from a conversation can become an HTML page of this kind. A download link does not need this if the window handles downloads.
- `feat/m4-5-mcp-connectors` was not on the remote during the audit, so it was not compared.

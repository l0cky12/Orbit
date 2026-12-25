# Checks, gaps and proof for feat/provider-settings-selector-cli

The checks ran on a computer with a load of 40 to 130 on 10 cores, because other work shared it. Several tests have time limits and missed them. Every test that failed was run again, and it passed. CI is the clean signal.

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run build`, `npm run lint` | pass |
| `npm run lint:rules` | 221 of 221 |
| `npm test` | 870 passed, 3 skipped, 1 timed out. The timed-out test, in `test/secret-redaction.test.ts`, passed when run again. |
| app: `npm run typecheck`, `npm run build` | pass |
| app: `node --test test/*.test.mjs` | 221 of 222. A speed test in `backup.test.mjs` missed its limit. That file then passed 22 of 22. |
| `tools/visual/interact.mjs` | 71 of 71 |
| `tools/visual/saving.mjs` | 174 of 180. The other 6 passed when run again. |
| `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` | pass |
| `npm run verify:live` | 10 of 10 flows |
| `npm run test:e2e` | 33 of 37. Two tests looked for the old rows and model ids, and this branch updates them. Two ran out of time. All 4 then passed. |

The saving check "shortcuts do nothing until Orbit has opened" also fails sometimes on unmodified `main`. On a slow computer, Orbit opens before the test presses the keys.

## Gaps

**Favorite button.** The composer has no favorite button on `main`. Favorites are the stars on the rows of the picker and the Favorites shelf in the picker. Both stay where they were, and no new button was added.

**Providers that are not offered as a program.** All three stay available with an API key.

| Provider | What was checked | What is missing |
|---|---|---|
| OpenRouter | `@openrouter/cli` 1.0.2 | It is a developer tool. It has no sign-in command and no chat command. |
| DeepSeek | `dsh` 0.3.0-rc.4 | It has no sign-in command and no command that lists models. |
| Gemini | Gemini CLI 0.74.1 | It lists models, but it signs in only inside its own interactive screen. |

OpenRouter and DeepSeek also work through OpenCode, after `opencode auth login` in a terminal.

**Model versions.**

- Claude Code names the version behind each alias, such as `opus` to `claude-opus-5-6`. It gives one version for each family, so older versions are not listed. If the list cannot be read, the family names stay.
- The OpenAI model list does not say which models can chat, so speech and embedding models stay in it. The new switches can hide them.

**Grok and OpenCode.**

- The Grok account used for the tests has no credits (HTTP 402). No Grok turn against xAI succeeded. The shape of a successful answer comes from the Grok documentation and from a run against a stand-in server.
- OpenCode 2.6.7 completed a turn with a local Ollama model. That run used the older `agent` key in the configuration. The `agents` key that ships was run against a stand-in server.
- Grok sends a second request that asks for a conversation title. The request carries the prompt and one function for the title. No option was found that turns it off.
- Grok accepts an image only on its command line, where other programs can read it. Orbit refuses images for Grok.

**Installs.** npm refuses to replace a dangling link and reports `EEXIST`. The install view shows that output.

## Proof that Grok and OpenCode run without tools

Each program ran against a stand-in server, in a folder with bait instructions, hooks, plugins and MCP servers that leave a marker when they run.

| Run | Tools in the request | Bait text in the request | Markers |
|---|---|---|---|
| Grok, default options | 25 | yes | 6 hooks, 2 MCP servers |
| OpenCode, default options | 12 | yes | MCP server, 2 plugins |
| Grok, as Orbit starts it | none | no | none |
| OpenCode, as Orbit starts it | none | no | none |

When the stand-in server asked for a tool that was not offered, the turn ended in an error and no marker appeared. Versions: Grok 1.0.112 and OpenCode 2.6.7. The runs used the build before the branch moved to the newest `main` and before Orbit refused images for Grok.

## Review findings that were declined

An independent review by another model gave 11 findings. Eight were fixed. These three were not.

- **Pin exact versions of Grok and OpenCode.** Codex has a pin because Orbit switches off a list of known Codex features, and a new version can add one. Grok gets an allow list with no tools, and OpenCode gets a rule that denies every tool. Orbit also checks the major version of OpenCode.
- **Remove secrets from the installer output.** npm hides credentials itself. Orbit does not pass its API keys to npm. The output belongs to the owner of the computer, and the existing filter would remove long paths from it.
- **Start the sign-in when Orbit first sees an install that finished earlier.** That would open a sign-in page at app start without a request. The row shows **Signed out** with a **Sign in** button.

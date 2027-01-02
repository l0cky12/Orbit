# Reference

## Files

The daemon keeps everything in one home directory. The default is `~/.agentd`. Set `AGENTD_HOME` to use another one.

| File | Contents |
|---|---|
| `config.json` | Your configuration. Optional. |
| `vault.enc` | The entries of the Vault, encrypted. The key is in the Secret Service, or in `keychain/`. |
| `vault.locked` | An empty marker while access to Vault and Website Logins is paused on this computer. |
| `provider-keys.enc` | The API keys of model and speech providers, encrypted. The key is in the Secret Service, or in `keychain/`. |
| `secrets.json` | The Google client and your connectors. You can add API keys here, and the daemon encrypts them when it starts. Optional. Must have mode `0600`. |
| `google-accounts.json`, `google-accounts-<client hash>.json` | Google accounts, their services, and each service’s default account. The packaged Google client has a separate file and keychain entries. Tokens stay in the keychain. |
| `google-meet/` | Chrome profiles with a Google sign-in, from when Bots could join calls. Nothing uses them any more. [Remove them](google-meet.md#google-profiles-from-before) in **Settings > Meetings**. |
| `vault-in-use` | A marker for older forms. Skydocked removes it after moving those forms into `vault.enc`. |
| `slack-workspaces.json` | The Slack workspaces and their delivery channels, without any token. The daemon writes it. |
| `slack.sqlite` | The Slack triggers, the events that matched them in the last seven days, the keys of the events from the last two days, and the replies that still have to be posted. |
| `keychain/` | The [logins for websites](#logins-for-websites), the refresh tokens of Google accounts, Slack tokens, webhook secrets, and the encryption keys of the Vault and `provider-keys.enc` in an encrypted file, if the system has no Secret Service. |
| `token` | The API token. The daemon creates it. |
| `endpoint.json` | The address of the running daemon. |
| `agentd.sqlite` | Events, memories, transcripts and reports of [recorded calls](google-meet.md), the shared dictionary, cron jobs, routines, the runs of both, trigger events, your choices about [provider skills](#skills-from-your-providers), with their categories and summaries, and [downloaded skill packs](#skill-packs-and-bot-templates). |
| `call-words.sqlite` | What was said in voice calls that have no saved report yet. A backup leaves it out. |
| `agentd.sqlite.v<version>-<time>.bak` | A copy of the database from before an upgrade. The daemon keeps the three newest. See [how to restore one](troubleshooting.md#restore-the-database-from-a-backup). |
| `lock.sqlite` | A lock that stops a second daemon from using the same home. |
| `workspace/` | The default workspace. |
| `notifications.json` | The iPhones that get [notifications](#notifications), with their push tokens and ntfy topics. The daemon writes it. |
| `apns.json` | The credentials for push over APNs. Optional. Must have mode `0600`. |
| `skills/` | Your [skills](#skills), one folder each. The daemon creates it. |

## Configuration

The daemon reads `config.json` when it starts. It refuses to start if the file has an unknown key.

| Key | Default | Meaning |
|---|---|---|
| `workspace` | `workspace` | The directory for file tools and commands. A relative path starts at the home. It must not contain the home. |
| `port` | `7717` | The local port. `0` picks a free one. |
| `approvalReviewer` | Current model, or Sonnet for a Bot on Claude Haiku | Optional `{ "provider": "...", "model": "..." }`. Permissions can override the reviewer while the daemon runs. Skill sorting still uses this configuration. |
| `provider` | Claude | The model service that answers. See the table below. |
| `maxModelCallsPerTurn` | `50` | A turn fails after this many model calls. |
| `compactAtTokens` | `150000` | A new turn starts with a summary when the conversation has reached this size. |
| `memoryTokenBudget` | `8000` | The most memory the daemon stores and adds to a prompt, estimated as four characters for each token. |
| `commandTimeoutMs` | `60000` | The default and the longest time for one command, up to 2,147,483,647 milliseconds. |
| `outputLimitBytes` | `32768` | The most output one tool returns, in bytes, with the `[output cut]` mark included. For a command, the limit applies to stdout and stderr separately. Short status messages from the daemon and your notes on denied calls do not count. |
| `byoBoxImage` | `ghcr.io/l0cky12/orbit-box:debian13` | The public container image for boxes. A Docker host builds it from `boxSource` when it cannot download it. |
| `boxSource` | `https://github.com/l0cky12/grok-bot-clone.git#main` | The Git repository and the branch or tag that hosts build the box image from. |
| `publicUrl` | none | The address at which the internet reaches this daemon, such as `https://box.example.ts.net`. Skydocked shows it in webhook addresses. See [Receive webhooks](#receive-webhooks). |
| `googleKeepAliveDays` | `30` | The daemon renews the sign-in of a Google account that nobody used for this many days, because Google drops one after six months. `0` turns this off. |
| `browser.path` | The Chrome that Skydocked downloaded, or else the first Chromium or Google Chrome on `PATH` | The absolute path of the Chromium that Bots browse with. With a path here, Skydocked downloads no browser. |
| `browser.idleMs` | `600000` | A page that is not used for this long closes. Chromium stops with the last page. |
| `skillCatalogs` | `[]` | Up to eight more GitHub repositories for [skill packs and bot templates](#skill-packs-and-bot-templates). Give each as `owner/repository`. |
| `mcpServers` | `{}` | MCP servers by name. A name has only letters, digits, and hyphens. |
| `cloudUrl` | | The address of a Skydocked Cloud. It turns on Skydocked Cloud in **Settings > Account**. |
| `tailscaleControlUrl` | Tailscale | The address of another control server for Tailscale accounts, such as Headscale. |

The `kind` of the provider decides which other keys it takes:

| Kind | Service | Keys |
|---|---|---|
| `anthropic` | Anthropic API | `model` (default `claude-opus-5-6`), `effort` (default `medium`), `baseURL` |
| `openai`, `xai`, `openrouter`, `opencode`, `groq`, `mistral`, `deepseek`, `moonshot`, `zai`, `minimax`, `qwen`, `meta`, `cohere`, `perplexity`, `together`, `fireworks`, `cerebras`, `huggingface`, `nvidia`, `vercel`, `deepinfra`, `sambanova`, `nebius`, `novita`, `siliconflow`, `chutes`, `requesty`, `venice`, `poe`, `upstage`, `stepfun`, `ollama-cloud` | The API of that service, see [hosted providers](#hosted-providers) | `model` (required), `effort`, `baseURL`, `apiKeyName` |
| `gemini` | Gemini API | `model` (required), `baseURL`, `apiKeyName` |
| `ollama` | Ollama, on this computer by default | `model` (required), `effort`, `baseURL`, `apiKeyName` |
| `openai-compatible` | Another server with an OpenAI-compatible API | `model` (required), `baseURL` (required), `effort`, `apiKeyName` |
| `claude-cli`, `codex-cli`, `grok-cli`, `opencode-cli` | The installed Claude Code, Codex, Grok, or OpenCode program, with its own sign-in | `model`, `effort` |
| `fake` | None. It follows `call <tool> <json>` and `recall <word>` lines in the message. | |

#### Hosted providers

Every one of these takes an API key in **Settings > Providers**. Name it in `config.json` only to change its address, its model or the name of its key. agentd reads a key with the name below from its environment. It reads one from `secrets.json` for `openai`, `xai` and `openrouter`, and for each provider that `config.json` names. Otherwise a name such as `HF_TOKEN` stays a secret of your Bots.

| Kind | Service | Key |
|---|---|---|
| `openai` | OpenAI | `OPENAI_API_KEY` |
| `xai` | xAI | `XAI_API_KEY` |
| `openrouter` | OpenRouter | `OPENROUTER_API_KEY` |
| `opencode` | OpenCode Zen | `OPENCODE_API_KEY` |
| `groq` | Groq | `GROQ_API_KEY` |
| `mistral` | Mistral | `MISTRAL_API_KEY` |
| `deepseek` | DeepSeek | `DEEPSEEK_API_KEY` |
| `moonshot` | Moonshot AI (Kimi) | `MOONSHOT_API_KEY` |
| `zai` | Z.ai (GLM) | `ZAI_API_KEY` |
| `minimax` | MiniMax | `MINIMAX_API_KEY` |
| `qwen` | Qwen (Alibaba Cloud) | `DASHSCOPE_API_KEY` |
| `meta` | Meta (Llama API) | `LLAMA_API_KEY` |
| `cohere` | Cohere | `COHERE_API_KEY` |
| `perplexity` | Perplexity | `PERPLEXITY_API_KEY` |
| `together` | Together AI | `TOGETHER_API_KEY` |
| `fireworks` | Fireworks AI | `FIREWORKS_API_KEY` |
| `cerebras` | Cerebras | `CEREBRAS_API_KEY` |
| `huggingface` | Hugging Face | `HF_TOKEN` |
| `nvidia` | NVIDIA | `NVIDIA_API_KEY` |
| `vercel` | Vercel AI Gateway | `AI_GATEWAY_API_KEY` |
| `deepinfra` | DeepInfra | `DEEPINFRA_API_KEY` |
| `sambanova` | SambaNova | `SAMBANOVA_API_KEY` |
| `nebius` | Nebius | `NEBIUS_API_KEY` |
| `novita` | Novita AI | `NOVITA_API_KEY` |
| `siliconflow` | SiliconFlow | `SILICONFLOW_API_KEY` |
| `chutes` | Chutes | `CHUTES_API_KEY` |
| `requesty` | Requesty | `REQUESTY_API_KEY` |
| `venice` | Venice | `VENICE_API_KEY` |
| `poe` | Poe | `POE_API_KEY` |
| `upstage` | Upstage | `UPSTAGE_API_KEY` |
| `stepfun` | StepFun | `STEPFUN_API_KEY` |
| `ollama-cloud` | Ollama Cloud | `OLLAMA_API_KEY` |

#### Coding agents

agentd can also use a coding agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com). Its kind starts with `acp-`, and `config.json` does not name it. You install it in **Settings > Providers**. This needs Linux and `bwrap`.

The agent only writes the answer. It runs in a sandbox without your files, the workspace or the home of agentd, and it holds only its own account. agentd stops it when it starts a tool of its own or asks for a permission. The tools of the Bot run in agentd, with your permissions. The sandbox shares the network, so an agent can reach the internet, this computer and the local network. A program of your own must be in a folder of its own, outside the workspace and the home of agentd, because the agent can read that folder.

agentd installs a version that it knows: an npm package without install scripts, or a download with a known SHA-256. An agent of your own is an npm package with an exact version, or the full path of a program.

An MCP server has these keys:

| Key | Default | Meaning |
|---|---|---|
| `command` | required | The program to start. The daemon talks to it over stdio. |
| `args` | `[]` | Its arguments. |
| `env` | `{}` | Extra environment variables. Values can use secrets. |
| `safeTools` | `[]` | MCP transport setting. Connected app calls still go to Auto-review. |
| `timeoutMs` | `60000` | The longest time for one request. |

This example adds a file server and gives another server a secret:

```json
{
	"mcpServers": {
		"files": {
			"command": "npx",
			"args": ["-y", "@modelcontextprotocol/server-filesystem@1.0.0", "."],
			"safeTools": ["read_text_file"]
		},
		"tracker": {
			"command": "/usr/local/bin/tracker-mcp",
			"env": { "TRACKER_TOKEN": "{{secret:TRACKER_TOKEN}}" }
		}
	}
}
```

## Secrets

Save secrets in **Settings > Vault**. You can also put them in `secrets.json`: a name has only letters, digits, and underscores, and a value has at least 8 characters. When `agentd` starts, it moves them to the Vault as API keys, and the names stay the same. The API keys of providers move to `provider-keys.enc`, where they replace a saved key of the same name, and no Bot can use them. The Google client and a value over 60,000 characters stay in the file. So does a name that the Vault already has with another value: the Vault's value is the one in use.

Tool arguments cannot expand `{{secret:NAME}}`. You can still configure a trusted MCP server with an API key in its environment. An approved browser sign-in uses Website Logins. See [Vault storage and access](vault-parity.md) for redaction limits and upgrade instructions.

### Logins for websites

A login has a site, a user name, and a password with at least 8 characters. The site is one exact `https` host, so `example.com` and `www.example.com` need two logins.
The daemon keeps logins in the keyring of the desktop, which it reaches with `secret-tool`. Without a keyring it encrypts them with AES-256-GCM in `keychain/secrets.enc`. The key is next to that file, so the encryption protects a copy of the file, and not the whole folder.
No reply of the API contains a password as text. A site can still draw one in the [live view](#live-view), which only you see.

### Vault forms in chat

A Bot can ask for a secret with the tool `request_secret_form`. Skydocked saves your answer in `vault.enc`.
`agentctl` and the approval route can deny a form, but not approve it.
The turn learns only the names. One field is `{{secret:NAME}}`, and several fields are `{{secret:NAME_FIELD}}`.
A secret in a form has at least 8 characters too. The Vault does not take a secret that is a common word of Skydocked itself, such as `password`.
Forms appear under API keys in Settings. Encrypted Vault backups include every current form field. To change a form value, ask the Bot to replace it. Skydocked keeps earlier secrets on this computer to redact them in chat.
While the keyring is locked, no Bot can answer, because `agentd` could not keep the saved values out of the chat.

## Connectors

[Set up a connector](connectors.md) has the steps for each service.

A connector is an MCP server that you add while the daemon runs. The servers in `mcpServers` keep working, and do not appear in the list of connectors.
The daemon keeps connectors in `secrets.json`, under the key `mcp-connectors`. It writes the file itself, so stop the daemon before you edit it.
A daemon from before this feature refuses a `secrets.json` that has this key.

The body of `POST /v1/connectors` has one of three forms:

- `{preset, values}`, with the ID of a preset and a value for each of its fields.
- `{preset, cli: true}`, which uses the sign-in of the program of that preset on this computer.
- `{name, server}`, with a name of up to 40 letters, digits, and hyphens.

A `server` has one of two types:

| Type | Keys |
|---|---|
| `stdio` | `command`, `args`, `env`, `secretEnv` |
| `http` | `url`, `auth` |

Put keys in `secretEnv`, never in `args`. A reply shows `command` and `args` in full, and only the names in `env` and `secretEnv`. It never shows a value in either one.
The `auth` of a remote server has one of three types:

| Type | Keys | Use |
|---|---|---|
| `none` | | The server is open. If it answers with 401, the daemon changes the type to `oauth`, and the connector needs a sign-in. |
| `token` | `token`, `header` | The daemon sends the token in `Authorization` as a Bearer token. In any other `header`, it sends the token alone. |
| `oauth` | `clientId`, `clientSecret`, `scope` | You sign in with the browser. Without a client ID, the daemon registers itself with the service. |

A server with a token or a sign-in must use `https`, unless it runs on this computer. The daemon supports Streamable HTTP, not the older SSE transport.

| Preset | Fields | Program | Server |
|---|---|---|---|
| `github` | `{}` for browser sign-in with `SKYDOCKED_GITHUB_BROKER` and `SKYDOCKED_GITHUB_APP_SLUG`, or device sign-in with `SKYDOCKED_GITHUB_CLIENT_ID`, or `token` for a personal access token | `gh` | The server that GitHub hosts |
| `google-workspace` | `service`, `clientId`, `clientSecret` | | The server that Google hosts for `gmail`, `drive`, or `calendar` |
| `vercel` | `{}` for browser sign-in, or `token` for a read-only connection | `vercel` | Vercel MCP for browser sign-in, or the Vercel API for token and CLI connections |
| `tailscale` | | | The daemon, with one device in each tailnet |

The GitHub App preset has `githubApp: true`. During login, `login.phase` is `authorize` for the browser sign-in or `install` for repository selection. After approval, `server.auth.installations` lists the installation ID, owner, organization flag, and repository selection mode for each accessible installation. GitHub enforces the grant on each request. GitHub triggers use the Marketplace preset. A custom MCP server at the same address cannot supply credentials to triggers.

For Vercel, `{"preset":"vercel","values":{}}` creates an `http` connector. Start browser sign-in with `POST /v1/connectors/vercel/login`. Vercel controls the available tools and permissions. An explicit `values.token` or `cli: true` creates a read-only `service` connector. You cannot add a `service` in the `{name, server}` form.
For Tailscale, the `server` has the type `tailnet` and a list of `accounts`, each with an `id`, `login`, `tailnet`, `status`, and `error`. The first account is the default. The `status` is `off`, `signing_in`, `connecting`, `connected`, `needs_sign_in`, `needs_approval`, or `error`. You cannot add this server in the `{name, server}` form either.
`GET /v1/connectors/cli/:program` reports the sign-in of `gh` or `vercel` on this computer. A `state` is `missing`, `signed_out`, `failed`, or `ready`. With `ready` comes the `account`, and with `signed_out` and `failed` comes the `error`.

Google needs an OAuth client that you make in the Google Cloud console. Add the `redirectUrl` from `GET /v1/connectors` to that client.
Each Google app is its own connector, with its own sign-in.
The redirect URL contains the port of the daemon, so keep `port` fixed if you use a client of your own.

Skydocked Home forwards these routes, except `GET /v1/connectors/cli/:program`. Through Home, `POST /v1/connectors` takes only the form `{preset, values}`. The daemon answers the other two forms with 403. It gives the same answer to a change of a connector that you added by hand or that uses the sign-in of a program.

A connector has a `status` of `disabled`, `connecting`, `connected`, `needs_sign_in`, or `error`. Its `toolCount` is `null` unless it is connected.
The daemon gives up on a remote server that does not connect and list its tools within 15 seconds. A local program has 30 seconds.
It refuses an answer of more than 16 MB, a tool list of more than 4 MB, and a key or token of more than 8,000 characters.

## Boxes

[Give Bots their own computers](boxes.md) has the steps.

The daemon keeps the attached hosts in `box-hosts.json`. The file holds names, addresses and settings, and no key. Tokens are in the keychain. `box-placement.json` holds which Bot uses which box, and `box-machines.json` holds the VMs that Skydocked made.

| `platform` | `address` | Connection |
|---|---|---|
| `docker`, the default | `unix:///var/run/docker.sock` | A Docker socket on this computer |
| `docker` | `ssh://user@host:port` | `docker system dial-stdio` on that computer, with your SSH key. The user and the port are optional. |
| `vb` for VirtualBox, `hv` for Hyper-V | `local` or `ssh://user@host:port` | The command line of the hypervisor |
| `pve` for Proxmox VE, `nas` for TrueNAS, `vs` for vSphere | `https://host:port` | The API of the hypervisor, with `token` |

There is no `tcp://` address, because an open Docker port gives control of the host to everyone who can reach it.

| Route | Effect |
|---|---|
| `GET /v1/boxes` | Lists each host with its status and its boxes |
| `GET /v1/boxes/network` | Says whether a connector links a managed Home to the network of its owner, and gives the SSH key of Home. `null` elsewhere |
| `GET /v1/boxes/discovery` | Lists Docker, VirtualBox and Hyper-V on this computer |
| `POST /v1/boxes/hosts/check` | Tries a host, saves nothing, and returns `{certificate}`: the SHA-256 fingerprint of a certificate that no authority signed, or `null`. With a fingerprint, the token was not sent yet. |
| `POST /v1/boxes/hosts` | Attaches a host from `{name, address, platform?, settings?, token?}`, after it has answered. `settings.certificate` is the fingerprint to trust. The same name, platform and address again replaces the token, the settings and the certificate. |
| `DELETE /v1/boxes/hosts/:host` | Forgets a host. Its containers keep running. Refused while a Bot uses it, or while Skydocked has VMs on it. |
| `POST /v1/boxes/hosts/:host/provision` | Begins to set up a box from `{name, bot, isPrivate}`, with its image or VM, and answers at once. `bot` can be `null`. |
| `GET /v1/boxes/placement` | Returns the default box, the box of each Bot, and the private boxes |
| `PUT /v1/boxes/placement/default` | Sets the default from `{target}`. Send `{host, box, instanceId}` from the reviewed computer or `null` for this computer. |
| `PUT /v1/boxes/placement/bots/:bot` | Gives a Bot a box from `{target}`. Send the reviewed `{host, box, instanceId}` or `null` to follow the default. |
| `POST /v1/boxes/placement/bots/:bot/screen` | Returns `desktopUrl` for the screen of one Bot |
| `POST /v1/boxes/hosts/:host/boxes` | Creates and starts a box from `{name}` |
| `GET /v1/boxes/hosts/:host/boxes/:box` | Reads one box |
| `POST /v1/boxes/hosts/:host/boxes/:box/start` | Starts a box |
| `POST /v1/boxes/hosts/:host/boxes/:box/stop` | Stops a box and keeps its files |
| `POST /v1/boxes/hosts/:host/boxes/:box/connect` | Returns `desktopUrl`, and the address and token for a phone |
| `DELETE /v1/boxes/hosts/:host/boxes/:box/instances/:instance` | Deletes the instance selected from `GET /v1/boxes`. Use the listed `instanceId` from the confirmation, even when releasing a missing reservation. A changed instance returns 409. Refresh and confirm again. |
| `DELETE /v1/boxes/hosts/:host/boxes/:box` | Older clients receive 409. Update the client and server before deleting a box. |

The state of a box is `starting`, `running`, `unhealthy`, or `stopped`. `detail` says what a setup is doing, or why it failed. `lost` is `true` for a box that never worked or whose VM is gone, and only such a box can be deleted while a Bot uses it. Names have up to 32 lowercase letters, digits, and hyphens.
A box gets a port from 7720 to 7819, up to 4 GB of memory, and up to 2,048 processes. Up to 16 Bots can have a screen in one box.

The `agentd` in a box also has these routes. The `agentd` that holds the conversation calls them, after the rules and the approval:

| Route | Effect |
|---|---|
| `POST /v1/box/calls` | Runs one file, command or browser tool for a Bot |
| `POST /v1/box/file-version` | Returns the version of a file, so that an edit does not overwrite a newer one |
| `PUT /v1/box/files` | Saves a copy of a file that the user sent in the chat |

## Tools

The table describes a user-started chat in Auto-review. Auto-review uses three levels for built-ins and all connected apps. Requested, low-impact work can run. Saved rules apply within their limits, with Never allow before Ask first before Never ask. Significant changes and messages to people need your decision unless specifically pre-approved. Spending and possible loss of access always stop. The reviewer treats tool descriptions as hints. A failed check asks you. A Bot can propose a new rule, and only your approval saves it. See [approval order and exceptions](../SECURITY.md#approvals).

In the Access column, `safe` describes the tool’s default classification. Auto-review still checks the requested action and your rules. `web_search` is the exception. It runs without a review unless you have saved rules, and then only a rule that matches the search can stop it.

| Tool | Access | Input |
|---|---|---|
| `propose_permission_rule` | always asks | On desktop, propose the exact `rule` and `list` you requested. Only your tap saves it. |
| `open_in_browser` | safe, for a message from the user | Opens an http or https `url` in a new tab of the default browser. Windows only. It shows a card once the conversation holds text from outside. |
| `weather_forecast` | safe | Public `city`, optional two-letter `country` code and `region` name. Open-Meteo supplies the location, current conditions and local daily forecast. |
| `web_search` | safe | `query`, up to 500 characters. Skydocked sends the search terms to Bing. It runs without asking, except in Auto-review when an outside event started the run. |
| `read_file` | safe | `path`, and `containing` for only the lines that have this exact text |
| `list_files` | safe | `path` |
| `write_file` | auto-review | `path`, and either `content` for the whole file or `find` and `replace` for one exact match |
| `ask_question` | safe | `questions`, 1 to 8, each with `id`, `prompt`, 1 to 9 `options` of `{id, label, style?}`, `select?`, `allowCustom?` |
| `run_command` | simple reads allowed, otherwise auto-review | `program`, `args`, `cwd`, `env`, `timeoutMs` |
| `run_command_with_network` | auto-review | Same arguments as `run_command`. Scheduled runs ask by default. |
| `browser_open` | auto-review | `url`, which starts with `http://` or `https://` |
| `browser_read` | safe | `from`, the line to start at, optional. Without it, a repeated read can return only the lines that changed. |
| `browser_click` | auto-review | `site`, `element`, `label` |
| `browser_type` | auto-review | `site`, `element`, `label`, `text`, and `submit` to press Enter afterwards |
| `browser_sign_in` | always asks | `site`, and `username`, `password`, or both. Each is a field, as `element` and `label`. |
| `browser_screenshot` | safe | |
| `memory_write` | auto-review; with `share`, the [sharing rules](design.md#facts-that-bots-share) | `fact`, up to 500 characters, `category`, `subject`, up to 80 characters, `share`, `source` with a `kind` and an exact `quote`, `applies`, `ends` as YYYY-MM-DD, `changes_often` |
| `memory_forget` | auto-review | `fact`, the exact text, and its `subject` if it has one |
| `memory_recall` | safe | `query`, `category`, `subject`, `limit`, all optional |
| `memory_look_up` | safe | `fact`, the exact text, its `subject` if it has one, and one `question` about the chat it came from |
| `list_computers` | safe | |
| `connect_cloud` | always asks, with a form | `cloud`, `fly` or `hetzner` |
| `create_cloud_computer` | always asks, with the price | `cloud`, `name`, `region`, `size` |
| `use_cloud_computer` | always asks, with a form | `bot`, `cloud`, `computer`, `provider`, `model` |
| `list_teammates` | safe | |
| `read_settings` | safe | |
| `change_setting` | safe, and always asks after the chat held text from outside | `change`, with `setting` and `bot` or `value`. The settings are `bot_pinned`, `theme`, `accent`, `density`, `send_key` and `sound`. |
| `request_setting_change` | always asks | `change`, with `setting` `notifications` or `bot_name`, and `value` |
| `send_to_agent` | safe | `to`, `message`, `priority` |
| `read_transcript` | safe | `agent`, `limit` |
| `spawn_subagent` | safe | `title`, `task` |
| `check_subagent` | safe | `id` |
| `message_subagent` | safe | `id`, `message` |
| `stop_subagent` | safe | `id` |
| `skill_list` | safe | |
| `skill_load` | safe | `slug`, `file` for a helper file |
| `skill_save` | auto-review | `slug`, `name`, `description`, `instructions` |
| `skill_delete` | auto-review | `slug` |
| `mcp__orbit-slack__list_channels`, `read_messages`, `search_messages`, `post_message` | auto-review | `workspace` and the fields of the tool. The daemon offers them when a workspace is connected. |
| `write_page`, `edit_page`, `read_page`, `list_pages` | safe | See [Pages](pages.md#tools) |
| `draft_external_message` | safe | `gmail` or `slack`. It makes a card and never sends. See [Draft & Send cards](#draft--send-cards). |
| `join_meeting` | safe, and only in answer to a message that the user typed | `keepLocal`. It opens and [records](google-meet.md#join-a-call) the call that the user linked in that message, or the one on their calendar. It takes no link, so a page or a file cannot name one. A rule that never allows it holds. On Linux only. |
| `control_meeting` | safe, and only in answer to a message that the user typed | `action`, which is `stop`, `mute`, `unmute` or `keep_local` |
| `read_meeting_notes` | safe | Optional `id` of a past call. It refuses a call that [stays on this computer](google-meet.md#calls-that-stay-on-this-computer). |
| `mcp__<server>__<tool>` | auto-review | Set by the server or connector |

A memory category is `user_profile`, `world`, `behavior`, or `workstream`. A new fact without a category gets `world`.
`remember` is the old name of `memory_write`. It takes only `fact`. The daemon still runs it for a session that was offered it, but does not offer it to new sessions.

With `containing`, `read_file` searches the whole file, up to 4 MB, and returns the number of matches, line 1, and each matching line with its number. If nothing matches and the file fits in `outputLimitBytes`, it returns the whole file. The search tells upper and lower case apart. If a file of 8,000 characters or more has the text only in another letter case, it returns those lines as possible matches. It refuses a longer file, and a file that is not UTF-8 text, because it could miss lines. It searches the text after redaction, so it cannot find a secret.

`run_command` starts one program without a shell, inside bubblewrap.
The program sees only the workspace, the system programs in `/usr`, some read-only settings from `/etc`, and an empty `/tmp`. A program that keeps its settings elsewhere in `/etc`, such as Java on Debian, can fail.
A program that is installed somewhere else, such as in your home, `/opt`, or `/snap`, is missing there.
If a signal ends the program, the exit code is 128 plus the signal number.
On Windows, the program runs in an AppContainer. It sees the workspace as the drive `W:`, Windows, most programs in `Program Files`, and an empty `TEMP`. A program that is installed for one user only, such as in `AppData`, can fail. `run_command` refuses a batch file, because `cmd.exe` would read its arguments again. Run `cmd.exe` with `/d /c` instead.
The daemon does not offer `run_command` when the sandbox cannot start.

The browser tools open pages in a Chromium without a window. The daemon offers them when it finds a Chromium at start, and always on a 64-bit x86 Linux desktop, where the user can [set up a browser](install.md#set-up-a-browser-for-your-bots) at any time. Without a downloaded browser, it looks on `PATH` for `chrome-headless-shell`, `chromium`, `chromium-browser`, `google-chrome-stable`, and `google-chrome`, in that order.
Each chat has one page, and up to three more that the page itself opens. The tools use the newest one, and one more page closes the oldest. `browser_open` closes all but the newest and loads the address there. A page comes back as text, with each control written as `[button 12 "Pay now"]`. `browser_click` and `browser_type` take the number and the label from there.
At most six chats have a page open at once. A seventh closes the page that was used longest ago, or is refused while all six are in use.
`browser_sign_in` fills in the login that you saved for the site, and presses Enter in the last field. The password goes only into a password field. The Bot does not see what was filled in, but a site can show the user name elsewhere after the sign-in.
`browser_screenshot` saves a JPEG picture in the workspace, and the model sees it. It is refused while the text of the page shows a secret, or a field has the saved user name. The daemon cannot see a secret in a frame or inside an image.
The browser does not read the text of frames, or transfer files. [Design](design.md#one-browser-for-every-bot) explains how it works.

The tools from `list_teammates` to `stop_subagent` move work between Bots. [Design](design.md#teammates-rooms-and-background-workers) explains them. A Bot is named by its id or its name.

## Vault

Use **Lock Vault** to pause access on this device. **Unlock Vault** checks the device credential store. Existing signed-in sessions stay active.

| Entry | Field names visible to Bots |
|---|---|
| API key | Its own name, such as `STRIPE_SECRET_KEY` |
| Website login | None. `vault_list` shows only the validated hostname when available. |
| Payment card | `CARD_4242_NUMBER`, `CARD_4242_EXPIRY`, `CARD_4242_ZIP` |
| Contact | None. `vault_list` shows contacts to Bots |

Renaming a login preserves its stored identifiers. Login titles and identifiers stay private because they can contain an earlier username or URL. The field names shown for other entries identify fields only.
An import of a `.env` file does not tick values that look like settings, such as `production` or `localhost:3000`, because `agentd` would hide those words in every chat.
A backup is one JSON file. Its key comes from your passphrase with scrypt (N=131072, r=8, p=1), and the content is encrypted with AES-256-GCM. A restore adds what is missing and keeps the newer version of each entry.
While `agentd` cannot read the Vault, for example with a locked keyring, no Bot can answer, because `agentd` could not keep the saved values out of the chat.

## Skills

A skill is a playbook in Markdown that you save once and use in many sessions.
Open Connect apps and choose Skills to create, edit or delete one. Each skill you write has a folder in `skills/` with a `SKILL.md` file.

```markdown
---
name: Weekly report
description: Use to write the Friday report from the work of the week.
---

1. Read `notes/week.md`.
2. Write three sections: done, next, and blocked.
```

The name of the folder is the slug of the skill. It has up to 64 lowercase letters and digits, with single hyphens between them.
The `name` has up to 80 characters and the `description` up to 1,024. `SKILL.md` can have up to 24,576 bytes.
A value in the frontmatter can be plain, quoted, or a block that starts with `>` or `|`. The daemon joins the lines of a value into one, and keeps other fields when you save the skill again.

The folder can also have helper files, such as templates. You add them yourself. `skill_load` lists up to 50 of them, up to three folders deep, and reads one when the model gives its path as `file`.
The daemon does not follow a symbolic link in `skills/`.

The model sees the slug, the name, and the description of each skill at the start of a session, and reads the rest with `skill_load`.
When you pick a skill in the picker or the slash menu, the daemon reads it before the model starts. This saves one model call. If a rule asks about or denies `skill_load`, or the skill cannot be read, the model gets your message without it and can call `skill_load` itself. A message that waits in the queue, or that only names a skill in its text, works that way too.
This catalog has up to 8,000 bytes, with up to 300 bytes for each description. If the descriptions do not fit, each skill has a short summary instead. Skills that still do not fit are listed by name only, and `skill_list` describes them. From about 300 skills on, some names are left out too.
Changes to who can use a pack, a provider skill or an Obsidian skill refresh the catalog of a Bot before its next model request. Other changes usually appear after the next summary.

### Skill packs and bot templates

Connect apps reads public GitHub catalogs without a GitHub connection. Private repositories, including the [Orbal-market catalog](https://github.com/l0cky12/Orbal-market) while it is private, require a GitHub connection with read access. If you signed in with the GitHub App, include the catalog under Connect apps, GitHub, Manage access. For a fine-grained token, grant read access to the repository contents.

1. Search for a pack such as `P-Stack` in Connect apps and open its details.
2. Choose Read skill to inspect the Markdown. The first five skills appear by default. Choose Show more to see the rest.
3. Choose Connect to make the whole pack available to all current and future Bots. The daemon checks each Markdown file against the reviewed catalog and saves the pack in one transaction.

A Bot can use a downloaded skill through its picker, slash menu or `skill_load`. A pack ID and skill ID form the slug, such as `pstack-sharpen`. Your own skill wins if its folder has the same slug. A pack takes priority over a provider skill for Bots with access to the pack.

Read skill shows the full Markdown file, up to 128 KiB. The Bot sees up to `outputLimitBytes` per tool call, including the guidance Skydocked adds before the Markdown. The default is 32 KiB. If a skill ends with `[output cut]`, ask the publisher to split it into shorter skills.

Bot access covers chats, rooms and routines owned by that Bot, including scheduled and event runs. Routines still use shared memory. A job without a recorded owner can use only packs shared with all Bots. When a desktop reconnects, it fills in any missing owners it previously saved on that computer.

Updates and saved packs appear first. In a long list, choose Manage skills to jump to your own skills. To read or uninstall a downloaded pack, open its details. You can do this offline.

When Review update appears, your Bots keep the approved copy until you approve a replacement. Choose Decline update to return to the installed copy, or Approve update to connect the new version for all Bots. A failed download leaves the previous copy intact. Removing access changes future skill lists and reads. It cannot undo actions a Bot took or erase text someone already quoted in a conversation.

For a new Bot, choose Bot templates and open a template. Edit the name, avatar and instructions before choosing Create. Cancel leaves your roster alone. Changes to the catalog never rewrite existing Bots.

#### Docker

Open **Apps → Developer tools → Docker**. Select a skill to read its instructions, or choose **Add** to download all 11 skills for your Bots. You can also find Docker by searching for a skill name such as `docker-compose-patterns`. As you scroll to [Information](images/docker-information.png), **Add** stays in the top bar.

![Docker in Apps](images/docker-install.png)

Skydocked downloads [Docker’s official v0.3.1 collection](https://github.com/docker/skills/tree/8afc2c6ef4e0ec2ea8e4ba024d0b884ea930b926/skills) from GitHub without a sign-in. It verifies the instructions and helper files against the bundled checksums before saving them. The pack works offline after installation. Adding it does not install Docker, start containers or grant command permissions.

In chat, type `/docker-` to choose a skill or ask a question such as “How should my Compose web service wait for PostgreSQL to be ready?” To remove the download, open **Manage Docker** and choose **Uninstall**. Your own skills and Docker projects stay in place.

#### Add another catalog

Follow the [catalog authoring guide](https://github.com/l0cky12/Orbal-market#publish-a-change) to add a skill or template. A merge that includes the generated `catalog.json` makes it available on refresh. Set `category` in a pack or template to group related entries.

To add another source, give readers access to its repository. Add a field such as `"skillCatalogs": ["your-team/your-catalog"]` to the daemon’s `config.json` and restart the daemon. The official catalog stays available. The Skills and Bot templates views offer catalog and category filters when there is more than one choice. Removing a source keeps its approved copies until you remove them.

Each workspace keeps its own downloads and approvals. A [move to Skydocked Home](skydocked-home.md#what-moves) leaves them on the original device. Home can read a private catalog only if its own daemon already has GitHub access.

### Skills from your providers

The daemon also finds the skills that you installed for the CLI providers, whichever provider answers your Bots. It looks in the folders that each program reads for every project:

| Provider | Folders |
| --- | --- |
| Claude Code | `~/.claude/skills` |
| Codex | `~/.codex/skills`, `~/.agents/skills` |
| Grok | `~/.grok/skills`, `~/.agents/skills`, `~/.claude/skills` |
| OpenCode | `~/.config/opencode/skills`, `~/.agents/skills`, `~/.claude/skills` |

If the environment of the daemon sets `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `OPENCODE_CONFIG_DIR`, or `XDG_CONFIG_HOME`, the daemon uses that folder.

Your Bots can use each of these skills right away, on every provider. You do not approve them. Open Settings, Skills to see them, sorted into Work, Personal and Other:

- The switch on a category or a skill keeps it from every Bot. A skill that you turn off stays off when it changes.
- The Bot menu limits a category or a skill to the Bots that you pick. The switch keeps that choice. Picking Bots for a category sets them for each skill in it.
- Select a skill to see what it does, read its files, or move it to another category.

The provider of `approvalReviewer`, or your default provider, chooses the category and writes the summary of a new skill. It gets the name and the description. A skill that has no category yet is in Other. If you turn Other off or pick its Bots in the meantime, the skill stays in Other.

**Read a skill before you install it.** Whatever is in these folders can give instructions to all your Bots. See [who can write to those folders](design.md#who-can-write-to-those-folders).

- The daemon looks once when it starts, and again when you open Settings, Skills or run `agentctl skill refresh`.
- A chat keeps the text of a skill that it has already read, also after you turn the skill off or it changes. Start a new chat to leave that text out.
- If two providers have different skills with the same slug, the Bots get the one that comes first in the table. The page names the providers whose version is not used.
- If a saved skill, a pack or a connected Obsidian skill has the same slug, the Bots get that one.
- The daemon never changes the files of a provider. It leaves out a skill with `disable-model-invocation: true`, because only you may start it. It also leaves out the skills of plugins and projects, and the ones that come with a program.
- `SKILL.md` can have up to 131,072 bytes here, and a helper file up to 1 MiB. `skill_load` cuts a text that is longer than `outputLimitBytes`.
- A skill can be a symbolic link to a folder elsewhere. The daemon then opens only files inside that folder.

### Obsidian

Connect in the Obsidian row of Connect apps turns on seven skills for notes, Bases and Canvas. It does not link a vault, and it gives your Bots no new files to read.

Four of the skills need a separate program: `defuddle` needs Defuddle, `knap` needs Knap, `obsidian-headless` needs Obsidian Headless, and `obsidian-cli` needs the Obsidian app with its command line turned on.

The Obsidian page has one switch and one Bot menu for all of them, and a switch for each skill. Turning everything off leaves Obsidian connected. Disconnect removes the skills and forgets those choices, so all seven are on when you connect again.

## Boxes in your own cloud

A box is a Debian 13 computer with `agentd` and a desktop, which runs in your own account at a cloud. The cloud bills you directly.

| | Fly.io (`fly`) | Hetzner Cloud (`hetzner`) |
|---|---|---|
| You need | An organization token | A project token with read and write access, and a Tailscale auth key for each box |
| Runs on | One Machine with a 10 GB volume. The form starts with 2 GB of memory, because Chromium with six open pages ran out of memory with 1 GB. | One Debian 13 server with Docker |
| Reached at | `https://<app>.fly.dev` | Port 7720 in your tailnet. The firewall of the server accepts nothing from the internet. |
| When nobody is connected | It sleeps, even if a Bot is still working. Opening it wakes it. While a Bot of the desktop app lives there, it stays on and costs the full monthly price. | It keeps running. |
| Cost when stopped | Storage, about $1.80 a month | The same as when it runs |

A Fly.io account without a credit card is on a trial, and Fly.io then [stops every Machine after 5 minutes](https://docs.fly.io/about/free-trial), even while you use the box. Its files stay, and **Connect** starts it again.

The daemon keeps the cloud tokens, and a key for each box, in the Secret Service of the computer. Without one, it keeps them in its own encrypted file, and the key of that file is on the same disk. It never writes them in plain text, and never shows a cloud token again.
Only the computer that created a box has its key, so only that computer can connect to it. A computer with the same cloud token can still list, start, stop, and destroy it.
The daemon does not keep the Tailscale key. Hetzner keeps it in the user data of the server, so use a key that works once.

The daemon checks that everyone can download `byoBoxImage` before it creates anything. It tells you whether the image is missing or private, or whether the registry is busy or down. In the second case, try again in a few minutes. If Fly.io cannot create the whole box, the daemon deletes the parts it made. If that fails too, the box stays in the list as `unhealthy`, and you must destroy it to end its cost.
On Hetzner, all boxes share a firewall named `orbit-box`. It is free, and the daemon never deletes it.
A box has a `state` of `starting`, `running`, `stopping`, `stopped`, or `unhealthy`. On Hetzner, `running` means that the server is on. The box in it needs a few more minutes the first time, and never answers if the Tailscale key was used or expired.
An `unhealthy` box did not start, or is not complete. Its `region` and `size` are `null` if the cloud does not know them.
If a Hetzner box starts with `run_command` unavailable, see [Recover command execution on an existing Hetzner box](hetzner-recovery.md).

## Commands

| Command | Result |
|---|---|
| `agentctl new [title]` | Creates a session and prints its ID. |
| `agentctl send <session> <text>` | Follows only the submitted turn. Exits with code 1 if the turn fails or is cancelled. |
| `agentctl watch [session]` | Follows the events of one session, or of all. |
| `agentctl sessions` | Lists the 50 newest sessions. |
| `agentctl approvals` | Lists the calls that wait for you. |
| `agentctl approve <session> <call> [note]` | Approves a call and follows the turn. |
| `agentctl deny <session> <call> [note]` | Denies a call and follows the turn. The model sees the note. |
| `agentctl cron add <schedule> <prompt> [--timezone <name>]` | Adds a job. The default time zone is the daemon's. |
| `agentctl cron list` | Lists the jobs. |
| `agentctl cron runs <job>` | Lists the 100 newest runs of a job. |
| `agentctl cron remove <job>` | Removes a job. |
| `agentctl memory list [--category <name>] [--subject <name>]` | Lists the saved facts. |
| `agentctl memory search <text> [--category <name>] [--subject <name>]` | Lists the facts that match, best match first. |
| `agentctl memory add <fact> [--category <name>] [--subject <name>]` | Saves a fact. |
| `agentctl memory remove <id>` | Deletes a fact. |
| `agentctl skill list` | Lists the skills that your Bots can use, and the folders that cannot be used. |
| `agentctl skill show <slug>` | Prints the name, the description, and the instructions of a skill. |
| `agentctl skill save <slug> <file>` | Saves a `SKILL.md` file as a skill, or replaces the skill. Takes only the name, the description, and the instructions from the file. |
| `agentctl skill remove <slug>` | Deletes a skill and its helper files. |
| `agentctl skill pulled` | Lists the [skills of your providers](#skills-from-your-providers), with the id and the category of each, and whether it is on. |
| `agentctl skill refresh` | Looks for the skills of your providers again, then lists them. |
| `agentctl skill review <id>` | Prints the `SKILL.md`, the helper files, and the folder of a provider skill. The start of the id is enough, if no other skill has the same start. |
| `agentctl skill on <slug>` | Turns a provider skill on again. |
| `agentctl skill off <slug>` | Keeps a provider skill from every Bot. |
| `agentctl doctor [--json]` | Checks Node, the daemon home, `config.json`, the daemon, the token file, whether bubblewrap can start a sandbox, and the provider. Prints `PASS`, `WARN`, or `FAIL` for each check, with a fix. Exits with 1 when a check fails. Prints no secret. |
| `agentctl status [--json]` | Prints whether the daemon runs, its address, and the installed Skydocked version. While the daemon runs, also prints the number of sessions (up to 50), calls that wait for you, and routines. Exits with 1 when the daemon does not run or does not answer. |
| `agentctl logs [--follow] [--lines <n>] [--file <path>]` | Prints the newest 100 entries of the [log](troubleshooting.md#read-the-log) of the daemon and the desktop app. Reads `--file`, else the `logs` folder in the daemon home, else an `agentd.log` of an older version. With `--follow`, prints new entries until you press Ctrl+C. |
| `agentctl completion <bash\|zsh\|fish>` | Prints a completion script for the commands and flags. For example, add `source <(agentctl completion bash)` to `~/.bashrc`, or run `agentctl completion fish > ~/.config/fish/completions/agentctl.fish`. |
| `agentctl backup [file] [--json]` | Saves `agentd.sqlite` and the `skills` folder in one file that only you can read. The copy of the database is consistent while the daemon runs. The file starts with one line of JSON: the format version, the time, the `agentd` version, a SHA-256 checksum, and the skill files. The database follows that line. The file leaves out `token`, `secrets.json`, `keychain/`, `config.json`, and the Slack workspaces and triggers. The default file is `agentd-backup-<date>-<time>.backup` in the current folder, with the time in UTC. Never writes over a file. |
| `agentctl restore <file> [--dry-run] [--json]` | Checks the backup: the format, the version, the checksum, the integrity of the database, its tables, and that every skill file stays in the `skills` folder. With `--dry-run`, prints how many memories, routines, and skills it would restore, and changes nothing. Without it, refuses while the daemon runs, moves the old database and skills to `before-restore/<time>/` in the daemon home, and puts the backup in their place. Exits with 1 when the check fails. |
| `agentd diagnostics [log]` | Prints a redacted report for a bug report and starts no daemon. It has the newest entries of the `logs` folder in the daemon home, or of the given file if there is no such folder. |
| `agentd sandbox` | Starts a command in the sandbox and prints `works` or `fails`. A problem report has the answer. |
| `agentd report [folder]` | Prints the log of a problem report: facts about this computer and the newest 2 MB of the log. A problem report keeps the newest 256 KB. The default folder is `logs` in the daemon home. |

A schedule is a cron expression with five fields, or six fields when the first one is seconds.

## HTTP API

The daemon listens on `127.0.0.1` only. Every request needs the header `Authorization: Bearer <token>`, except `GET /identity`, `GET /oauth/callback`, `GET /share/:token`, and `POST /slack/events`. See the separate request tables for [Pages](pages.md#http-api) and [recorded calls](google-meet.md#http-api).
Bodies and replies are JSON, except where the table says otherwise. An error reply is `{"error": "<message>"}`. A body can have up to 1 MiB, and one with a screenshot about 5 MB.

| Request | Body | Reply |
|---|---|---|
| `GET /identity?nonce=<nonce>` | | The proof that this is your daemon, as plain text. See [Identity check](#identity-check). |
| `GET /v1/health` | | `{status}` |
| `GET /v1/sessions` | | `{sessions}` |
| `POST /v1/sessions` | `{title?}` | 201 and the session |
| `POST /v1/sessions/:id/vault-forms/:callId` | `{values}`, with a text for each field | `{result}`, which is `saved` or `already_saved`. Never a value |
| `POST /v1/sessions/:id/vault-forms/:callId/dismiss` | | `{result}`, which is `dismissed` or `already_dismissed` |
| `GET /v1/sessions/:id` | Optional `?single=1` to exclude child topics from the status, approvals and event cursor | The session |
| `POST /v1/sessions/:id/messages` | Optional `?skill=<slug>`, a skill to read before the first model call. `{text, turnId?, selection?, persona?, voiceCall?}`. Set `voiceCall` to `standard` or `offline` on each call turn. Offline turns disable tools. | 202 and `{result}`, which is `started` or `duplicate` |
| `GET /v1/sessions/:id/follow-ups` | | `{sessionId, paused, messages}`. Each queued message has `id`, `text` and an opaque `revision` that changes when the daemon restarts. |
| `PATCH /v1/sessions/:id/follow-ups/:messageId` | `{text, revision}` using the revision shown when editing began | The updated queue. A missing revision returns 400. A changed or removed message returns 409. Reload the queue and let the user compare the versions before replacing newer text. |
| `GET /v1/sessions/:id/events?after=<seq>` | | `{events}`, up to 200 |
| `GET /v1/sessions/:id/stream` | | The events of one session, as SSE |
| `GET /v1/stream` | | The events of every session, as SSE |
| `GET /v1/sessions/:id/call` | | A WebSocket for a voice call. See [Calls](#calls). |
| `GET /v1/calls` | | `{calls}`, the running calls, each with its `sessionId` and `startedAt` |
| `GET /v1/permissions` | | Returns permissions and cloud route status. `botBlocks` maps Bot IDs to blocked connector names. The read-only `inheritedReviewer` shows the configured model when `reviewer` is omitted. |
| `PUT /v1/permissions` | Send only `{"botId":"bot-pip","blocked":{"notes":true}}` to change app blocks. Use `false` to remove a block. | Changes only the named connections for that Bot. All accounts on a connection share the block. |
| `PUT /v1/permissions` | Send `{"actions":[{"name":"mcp__notes__read_note","readOnly":true,"previous":null}],"rule":"allow"}` using the names, read-only flags and current rules from `GET /v1/tools`. | Sets the listed app actions to `allow`, `deny` or `null` (default) together. HTTP 409 means refresh before editing. |
| `PUT /v1/permissions` | For general settings, send the full GET result. This leaves `botBlocks` unchanged. `mode` is `auto` or `run`. `askFirst`, `neverAsk` and `neverAllow` each accept up to 100 rules of 1 to 1,000 characters. `reviewer` accepts `{provider, model}`, `null` for the chat model, or omission to inherit `approvalReviewer`. Without either, the chat model reviews, and Sonnet of the same account reviews for a Bot on Claude Haiku. | Returns saved settings. Old `computer` and `groups` choices retain only denials. Keep `routeThroughComputer` and `certs` when editing rules. |
| `GET /v1/usage-limits` | | `{since, limits, model, models, problem}`. Each limit has its `kind` (`bot` or `routine`), `id`, weekly `tokens` and the tokens `used` since Monday. `models` lists the Ollama models on this computer that can take over. See [Weekly limits](#weekly-limits). |
| `PUT /v1/usage-limits` | `{kind, id, tokens}`, or `{model}`. Use `null` to remove a limit, or to stop at a limit instead of going on. | The same view after the change |
| `PUT /v1/tools/:name/rule` | Only `{"rule":"deny"}` is accepted. | Older allow and ask requests return HTTP 400. |
| `DELETE /v1/tools/:name/rule` | | Clears the saved tool rule. |
| `GET /v1/approvals/history?format=json` | Use `format=csv` for a spreadsheet. | Returns decisions by people and rules. |
| `GET /v1/approvals` | | `{approvals}` |
| `GET /v1/sessions/:id/question-cards` | | `{cards}` |
| `POST /v1/sessions/:id/question-cards/:callId` | `{state: "answered", answers}` or `{state: "dismissed"}` | `{result, card}`, where `result` is `settled` or `already_settled` |
| `POST /v1/sessions/:id/approvals/:callId` | `{decision, note?}` | `{result}`, which is `decided` or `already_decided` |
| `POST /v1/sessions/:id/calendar/:callId` | `{calendars?, slot?}` to check availability, then `{token}` to approve | A preview with overlaps and a five-minute token, then `{result: "decided"}`. The Bot rechecks before saving. |
| `POST /v1/sessions/:id/reminders` | `{bot, action}` with a [reminder action](../src/reminders/reminders.ts) | `{items}` for the conversation, or `{binding, items}` for Google choices. Edits require the current reminder ID and version. |
| `POST /v1/reminders/claim` | `{}` | Claims pending desktop notifications and returns `{bots, delay?}` with the next delay in milliseconds. |
| `GET /v1/agents` | | `{agents}`, the Bots with their `id`, `name`, and `sessionId` |
| `PUT /v1/agents` | `{agents}`, each with `id`, `name`, `about?` (up to 400 characters), `instructions`, `sessionId`, and `selection?` | `{agents}`. Replaces the whole list. A Bot that is missing leaves its rooms, and its workers stop. |
| `GET /v1/subagents?session=` or `?agent=` | | `{subagents}`, every worker of one conversation that runs or waits for an answer, and then the 20 newest that ended. Each has its open `approvals` and `cards`. |
| `POST /v1/subagents/:id/stop` | | `{subagent}`. Changes nothing when the worker has ended. |
| `POST /v1/desktop/settings` | `{shown, done}`, the settings that the desktop shows and the changes that it saved, each with `id` and `problem` | `{changes, computers}`, the changes of Bots that wait for the desktop, and the cloud computer of each Bot that has one. A change comes again until `done` names it. Not on Skydocked Home. |
| `DELETE /v1/desktop/bots/:id/computer` | | `{computers}`. Brings a Bot back to this computer. 409 while it works. |
| `GET /v1/rooms` | | `{rooms}`, each with `members`, `lastMessage`, `replyMode` (`auto`, `everyone` or `speaker`) and `speakerId` (null outside Speaker mode). A room has `routing: true` while it chooses responders. |
| `POST /v1/rooms` | `{title, members}`, with at least two Bot ids | 201 and `{room}` in Auto mode |
| `GET /v1/rooms/:id` | | `{room}`, with the 200 newest `messages`, the open `approvals`, the `cards` that wait, and the `subagents` of its Bots. A card is a `question` with its `questions`, or a `draft` with its `draftId`. A member with `asks` has a card that waits. A reply or note carries the original user message’s `requestId`. The `runs` of a member are its turns, each with the `sessionId` and `turnId` that stop it and the `requestId` it works on. The `sessionId` and `turnId` of the member are those of the run that needs the user first. `gathers` holds, for each message that the speaker answers, the `reports` of the other Bots and the Bots it is `waitingFor`. |
| `PATCH /v1/rooms/:id` | `{title?, members?, replyMode?, speaker?}`. Use `"auto"`, `"everyone"` or `"speaker"` with a member id in `speaker` for the last option. Sending `speaker` alone still selects that Bot or sets Everyone when null. | `{room}` |
| `DELETE /v1/rooms/:id` | | `{removed}` |
| `POST /v1/rooms/:id/messages` | `{text, id?}` | 202 and `{result}`, either `posted` or `duplicate`. Valid @mentions select the recipients directly. Otherwise the [room mode](design.md#rooms) determines who replies. |
| `POST /v1/rooms/:id/stop` | | `{stopped}`. Cancels pending selections, clears queued deliveries, ends Bot turns and stops their workers. |
| `GET /v1/cron` | | `{jobs}` |
| `POST /v1/cron` | `{expression, prompt, timezone?}` | 201 and the job |
| `DELETE /v1/cron/:id` | | `{removed}` |
| `GET /v1/cron/:id/runs` | | `{runs}` |
| `GET /v1/routines` | Optional `?capabilities=1` | `{routines}`. With capabilities requested, `batchHistories` and `restoreOwners` indicate support for batch histories and restoring local owners. |
| `POST /v1/routines` | `{title, prompt, schedule, botId?}` | 201 and the routine |
| `POST /v1/routine-owners` | An array of 1 to 200 `{routineId, botId}` pairs | Desktop only. Returns `{restored}`. Skips missing routines, unknown Bots and routines that already have an owner. |
| `GET /v1/routines/suggestions/settings` | | `{enabled}`. Suggestions default to off. |
| `PUT /v1/routines/suggestions/settings` | `{enabled, resetDismissals?}` | `{enabled}` |
| `POST /v1/sessions/:id/routine-suggestions` | `{botId, turnId, timezone, count?}` | `{suggestion, eligible?, counted?}`. Pass `count: true` when the user chooses to count an eligible read. The suggestion can be `null`. |
| `POST /v1/sessions/:id/routine-suggestions/:offerId/dismiss` | `{}` | `{dismissed: true}` |
| `POST /v1/sessions/:id/routine-suggestions/:offerId/create` | `{botId, title, prompt, schedule, changeAlerts?}` | 201 and the timed routine with `restrictedRead: true` |
| `GET /v1/routines/:id/read-access` | | `{updatedAt, state, read?, review?, reason?}`. The state is `current`, `changed` or `unavailable`. |
| `POST /v1/routines/:id/read-access` | `{review}` from the latest access check | Updates access for the same Google account and source. The routine stays paused until you resume it. |
| `GET /v1/routines/:id` | | The routine |
| `PATCH /v1/routines/:id` | `{title?, prompt?, schedule?, paused?, baseUpdatedAt?}` | The routine or [409 on a stale version](#routines) |
| `DELETE /v1/routines/:id` | Optional `?baseUpdatedAt=<URL-encoded updatedAt>` | `{removed}` or [409 on a stale version](#routines) |
| `POST /v1/routines/:id/run` | | 202 and the run |
| `GET /v1/routine-runs?routine=:id&routine=:id` | 1–16 routine IDs | `{histories}` maps each existing ID to its 100 newest runs, newest first. Missing routines are omitted. |
| `GET /v1/routines/:id/runs` | | `{runs}`, the 100 newest |
| `GET /v1/routines/:id/events` | | `{events, hook, poll}`, for a routine that starts on events. `events` has the 100 newest. `hook.hasSecret` is null while the keychain does not open. |
| `POST /v1/routines/:id/review-skipped` | `{through}` from the routine’s `health` | `{reviewed: true}`. Later skips stay visible. No runs start. |
| `POST /v1/routines/:id/hook-secret` | | 201 and `{secret}`. Makes a new secret for a webhook, and the old one stops working at once. |
| `POST /v1/triggers/test` | `{schedule, routineId?}` | `{results}`: which samples and recent events the filter matches. Starts and records nothing. |
| `POST /hooks/:id` | An event, signed | 202 and `{accepted}`. Needs no token and accepts any `Host` header. It takes up to 256 KB, which must arrive within 5 seconds. |
| `GET /v1/providers` | | `{configured, cli, agents, api, accounts, connected, setAside}`. Each entry in `cli`, `agents` and `api` lists its `models`. An entry in `agents` and `api` has a `brand`, which is the same for each way to reach one product. `worksSignedOut` says that some models of a program need no account. `plan` is the provider's word for the plan, or null. `usesApiKey` says that a program pays with an API key. `configured.isStock` says that config.json names no provider. |
| `POST /v1/providers/:provider/accounts` | A [provider account action](#provider-accounts) | `{id, login}`. The reply never contains an API key. |
| `POST /v1/providers/agents` | `{name, command, args?, keyVariable?}`. `command` is an npm package with its version, or the full path of a program. | 201 and `{provider}`. Not available through Skydocked Home. |
| `DELETE /v1/providers/agents/:provider` | | `{removed}`. Removes an agent that you added, with its accounts. Not available through Skydocked Home. |
| `PUT /v1/providers/:provider/key` | `{value}` | The entry of the provider in `api`. The reply never contains the key. |
| `DELETE /v1/providers/:provider/key` | | The entry of the provider in `api` |
| `GET /v1/providers/:provider/login` | | `{login}` |
| `POST /v1/providers/:provider/login` | `{method?}` | 202 and `{login}` |
| `POST /v1/providers/:provider/login/code` | `{code}` | 202 and `{login}` |
| `POST /v1/providers/:provider/login/cancel` | | `{login}` |
| `GET /v1/providers/:provider/install` | | The installation, or `null` if none has started |
| `POST /v1/providers/:provider/install` | | 202 and the installation |
| `POST /v1/providers/:provider/install/cancel` | | The installation |
| `GET /v1/local-ai` | | What Ollama can do on this computer: `memory`, `gpu`, `server`, `plan`, the `model` to try first, the one that is `ready`, `isSlow`, the size of the `download`, `hasRoom`, and the last `run` |
| `POST /v1/local-ai/setup` | `{cloud?}` | 202 and the run. It installs and starts Ollama when needed, then downloads and tries a model. With `cloud`, it signs in to Ollama and uses a model of the plan. 409 while a run is on, or when Ollama is on another computer |
| `POST /v1/local-ai/cancel` | | The run |
| `GET /v1/speech-providers` | | `{providers}`. Each entry has `id`, `name`, `model`, and `key`, which says where the key comes from and never contains it. |
| `PUT /v1/speech-providers/:provider/key` | `{value}` | The entry of the provider. OpenAI and xAI share the key with their chat models. |
| `DELETE /v1/speech-providers/:provider/key` | | The entry of the provider |
| `POST /v1/transcriptions` | `{provider, sound}`. `sound` is a WAV file in Base64. | `{text}`, which is empty when the provider heard no words. The status is 502, with the reason, when the provider refuses, cannot be reached, or sends an answer without a text field. |
| `POST /v1/point-and-chat` | `{question, image, selection?}` | `{text, annotations, dropped}` |
| `GET /v1/draft-cards/:id` | | `{card}` |
| `PATCH /v1/draft-cards/:id` | `{changes, revision}`, with only the fields that changed | `{card}`. On 409, reload and reapply edits only to fields unchanged since that revision. |
| `POST /v1/draft-cards/:id/review` | `{draft, revision}` for a Slack draft | `{card}`, with the resolved Slack destination |
| `POST /v1/draft-cards/:id/send` | `{draft, revision}` | `{card}`, after the service answered |
| `POST /v1/draft-cards/:id/follow-up` | `{action, revision}` for a sent Gmail card. Use `schedule` with `dueAt`, `cancel`, `check`, or `review` and `send` with `draft`. | `{card}` with the updated follow-up state. Use the follow-up’s own revision. |
| `POST /v1/draft-cards/:id/discard` | `{revision}` | `{card}`. A stale open draft returns 409. Repeating a discard returns the closed card. |
| `GET /v1/memories?query=&category=&subject=` | | `{memories}`. Each filter is optional. |
| `POST /v1/memories` | `{text, category?, subject?}` | The memory. The status is 201, or 200 if the fact was already saved. The fact replaces an earlier one of yours that it contradicts. With `?import=1` it is not compared with the others. |
| `PATCH /v1/memories/:id` | `{text, category?, subject?}` | The memory with its new words. It keeps its sources and the Bots that read it. |
| `GET /v1/memories/sources` | | `sources`, with the place each fact came from, and `history`, the facts that no longer count |
| `POST /v1/memories/undo-share` | `{sessionId, callId}` | The fact that this call shared, which is private again. Its `scope` is `null` when you or another Bot shared it too, because then it stays shared. The status is 404 if this call shares nothing any more. |
| `POST /v1/memories/:id/private` | | The shared fact, which now belongs to the Bot that saved it. The status is 404 if no Bot saved it. |
| `DELETE /v1/memories/:id` | | `{removed}` |
| `GET /v1/dictionary` | | `{words}` |
| `POST /v1/dictionary` | `{words}`, up to 500 of 60 characters each | 201 and `{words}`, the whole list. A word that differs only in case, spaces, or punctuation replaces the saved spelling. |
| `DELETE /v1/dictionary/:word` | | `{removed}` |
| `POST /v1/voice/preflight` | `{voiceCall, selection?}` | `{ok: true}` when the provider resolves. `standard` checks configuration, and reads the model list of a command-line provider ahead of the first answer. `offline` also requires a text reply from the installed Ollama model on this computer. |
| `POST /v1/voice/cleanup/prepare` | `{instructions?, selection?}` | `{ok}`. Starts Claude Code for the next cleanup with the same choices. It sends nothing to a model. Other providers do nothing. |
| `POST /v1/voice/cleanup` | `{transcript, draft?, words?, cue?, instructions?, selection?, voiceCall?}` | `{text}`. `selection` names the model. Without it, the default model answers. Nothing is stored. |
| `POST /v1/voice/speech` | `{provider, voice?, text}`. `provider` is `xai`, `gemini`, `elevenlabs` or `deepgram`, `voice` is the id that the provider gives the voice, and `text` has up to 2,000 characters. With `?stream=1` the sound arrives while the service makes it, except from Gemini. | The sound, as 24 kHz mono samples of 16 bits, little-endian |
| `POST /v1/voice/sample` | `{provider, voice}` | One fixed line in the same format. The provider is asked once for each voice, and agentd keeps the sound in `voice-samples` in its home. |
| `GET /v1/voice/voices` | | `{voices}`, with the `id` and `name` of each voice in your xAI and ElevenLabs accounts. A provider without a key or an answer is left out. |
| `GET /v1/library` | | `{files, truncated}`, the newest first. Each file has `path`, `type`, `size`, and `modifiedAt`. `truncated` is true when the workspace has more than 5,000 entries or 20 levels of folders. |
| `GET /v1/library/preview?path=` | | `{file, preview}`. Text stops at 256 KiB, and an image at 8 MiB. With `&image=binary`, a complete image can arrive as `application/octet-stream`. The first line is the UTF-8 JSON file metadata followed by LF, then the raw image bytes. Other previews stay JSON. |
| `GET /v1/library/thumbnail?path=` | | `{data, duration}` for a video. `data` is a base64 JPEG. `duration` is in seconds or `null` if unknown. Both fields are `null` when a frame is unavailable. This includes systems without FFmpeg or where FFmpeg lacks `fd:` input support. |
| `GET /v1/library/content?path=` | | The bytes of the file |
| `DELETE /v1/library?path=` | | `{removed}` |
| `PUT /v1/attachments?name=` | Raw bytes up to 100 MB | 201 and `{path}` in the workspace |
| `GET /v1/skills` | | `{skills, broken}` without instructions. Use `?botId=<id>` to include packs for that Bot. The desktop uses `?allBots=1` to get summaries with access lists. With no filter, only packs shared with every Bot appear. |
| `POST /v1/skills` | `{slug, name, description, instructions}` | 201 and the skill |
| `GET /v1/skills/:slug` | | The skill, with its `instructions` and the names of its `files`. Use `?botId=<id>` for packs limited to a Bot. |
| `PUT /v1/skills/:slug` | `{name, description, instructions}` | The skill, which is created if it is missing |
| `DELETE /v1/skills/:slug` | | `{removed}` |
| `GET /v1/skill-packs` | | `{builtIn, catalogs, downloads, problems}` using local data only. `builtIn` lists the pinned catalogs supplied by the daemon. |
| `POST /v1/skill-packs/refresh` | `{}` | The same overview after reading the configured catalog indexes |
| `POST /v1/skill-packs/preview` | `{repository, packId, version, skillId}` | `{source}` for one reviewed file |
| `POST /v1/skill-packs/decision` | `{kind, repository, packId, previous}` plus the fields for the action | Updated overview. Send the previous download’s `revision`, or `null` for a first download. Both `download` and `access` take `skills` and `bots` as lists of IDs. Use `bots: null` for all Bots. Only `download` takes the reviewed `version`. Use `remove` to delete the copy. |
| `GET /v1/pulled-skills` | | `{skills, broken, groups, obsidian, isSorting}`. Each skill has an `id`, its `provider` and `folder`, a `category` and a `summary`, `enabled`, `bots`, and `others`: the providers with a different version that is not used. `bots` is `null` for all Bots. `groups` has the switch and the Bots of `work`, `personal`, `other` and `obsidian`. `state` and `isUpdate` are for older desktop apps. |
| `POST /v1/pulled-skills/refresh` | | The same list, after the daemon has looked again |
| `GET /v1/pulled-skills/:id` | | `{source, files}`: the whole `SKILL.md`, and the `name` and `text` of each helper file. Each text is cut at `outputLimitBytes`, as it is for a Bot. |
| `POST /v1/pulled-skills/access` | `{kind: "skill", slug, enabled?, bots?, category?}`, `{kind: "obsidian", slug, enabled?, bots?}` or `{kind: "group", group, enabled?, bots?}`. `bots` for a group applies to each skill in it. | The same list, after the change |
| `POST /v1/pulled-skills/:id/decision` | | 409. Provider skills need no approval since the switches. The error says where to turn a skill off. |
| `POST /v1/google/login/code` | `{callbackUrl}`. The address of a last page that did not load. | The overview. If `login` is still `pending`, Google asks again. Open its `url`. |
| `GET /v1/google` | | `{configured, services, login}`. Each service has its own `configured` flag and `accounts`. Each service lists its default account first. An account has a `problem` if it needs a new sign-in. |
| `POST /v1/google/login` | `{service, account?, attempt?, callbackPort?, shareWith?}`. Use one service ID and a unique attempt ID. `callbackPort` works as in `POST /v1/connectors/:name/login`, for both pages if Google asks twice. To reuse an account, provide its ID. Older clients can send `shareWith`. The daemon ignores it. | 202 and the overview. Open `login.url` in a browser. |
| `POST /v1/google/login/cancel` | `{attempt?}`. Use the ID of the pending attempt. | The overview |
| `PUT /v1/google/:service/default` | `{account}`. The ID of an account connected to that service. | The overview |
| `DELETE /v1/google/:service/accounts/:account` | | `{removed}`. Revokes the sign-in if this was the last service of the account. |
| `GET /v1/browser/bots/:bot/stream` | | What the browser of a Bot shows, as SSE. See [Live view](#live-view). |
| `POST /v1/browser/bots/:bot/actions` | `{page, action}` | `{done}`. `page` is the one from the live view, or `null` when no page is open. The daemon refuses the action when the browser shows another page by then. It refuses a click, scrolling, text, or a key also when the page has another document. |
| `GET /v1/browser/setup` | | `{state}`: `ready`, `missing`, `unsupported`, `installing` with `received` and `total` in bytes, or `failed` with `error`. `unsupported` means that the user has to install a browser. |
| `POST /v1/browser/setup` | | 202 and the same answer. Starts the download when the state is `missing` or `failed`. |
| `GET /v1/browser/logins` | | `{store, logins}`. `store` is `secret-service` or `encrypted-file`. Each login has a `site` and a `username`. |
| `PUT /v1/browser/logins/:site` | `{username, password}` | `{site}` |
| `DELETE /v1/browser/logins/:site` | | `{removed}` |
| `GET /v1/slack` | | `{workspaces, triggers, routines, deliveryProblem}`. A workspace has a `state` of `connected`, `connecting`, `waiting`, or `problem`. A trigger has its last five events in `recent`. |
| `POST /v1/slack/workspaces` | `{mode: "socket", botToken, appToken}` or `{mode: "events", botToken, signingSecret}` | 201 and the overview. Replaces the tokens of a workspace that is already connected. |
| `DELETE /v1/slack/workspaces/:team` | | `{removed}`. Deletes its tokens and triggers. |
| `PUT /v1/slack/workspaces/:team/delivery` | `{channels}`, up to 20 names or IDs | The overview |
| `POST /v1/slack/triggers` | `{name, workspace, routine, filter}`. `filter` is `{events, where?, channels?, senders?, keywords?, bots?}`. | 201 and the overview |
| `PATCH /v1/slack/triggers/:id` | Any of those fields, and `enabled` | The overview. Unless only the name changed, drops the events that `agentd` took before and that have not started a run. |
| `DELETE /v1/slack/triggers/:id` | | `{removed}` |
| `POST /slack/events` | An event from Slack, with `X-Slack-Signature` instead of the token | 200, or 401 if the signature is wrong or old. 500 if the event could not be kept, and 503 if the keychain has not returned a signing secret yet. Slack sends the event again after both. |
| `GET /v1/connectors` | | `{redirectUrl, presets, connectors}`. Through Home also `viaHome: true`, without the connectors that Home refuses. |
| `POST /v1/connectors` | `{preset, values}` or `{name, server}` | 201 and `{connector}`. Replaces a connector with the same name, unless a chat has an open call to it. |
| `GET /v1/connectors/cli/:program` | | `{login}`, with the sign-in of `gh` or `vercel` on this computer |
| `PATCH /v1/connectors/:name` | `{enabled?, safe?, token?, defaultAccount?}`. `defaultAccount` is the `id` of a Tailscale account. `token` replaces the token of a connector that uses one, and connects again, unless a chat has an open call to it. `safe` is an object of tool names and `true` or `false`. It leaves the other tools as they are. `enabled: true` changes nothing on a connector that is already on. | `{connector}` |
| `DELETE /v1/connectors/:name` | | `{removed}` |
| `POST /v1/connectors/:name/reconnect` | | 202 and `{connector}`. Closes the connection and opens it again. |
| `POST /v1/connectors/:name/login` | `{attempt?, callbackPort?}`. `attempt` is an ID that you choose for this sign-in. `callbackPort` is a port from 1024 to 65535 on which your program listens at `127.0.0.1`. The service then sends the browser there, and your program sends the address to `login/code`. An app with a client ID of your own ignores it, so read the port from `redirect_uri` in `login.url`. | 202 and `{connector}`. Open `login.url` in a browser. For Tailscale, this adds an account, and the daemon opens the page itself. Through Home, open `login.url` instead. |
| `POST /v1/connectors/:name/accounts/:id/login` | `{attempt?}` | 202 and `{connector}`. Signs in to a Tailscale account again, unless a chat has an open call to the connector. |
| `DELETE /v1/connectors/:name/accounts/:id` | | `{connector}`. Signs a Tailscale account out and deletes its keys. If the sign-out fails, the daemon keeps the keys and tries again at its next start. |
| `POST /v1/connectors/:name/login/code` | `{callbackUrl}` | `{connector}` |
| `POST /v1/connectors/:name/login/cancel` | `{attempt?}`. For Tailscale, `attempt` cancels only that sign-in, and refuses it if its start arrives later. `login.attempt` in the connector has the ID of the sign-in that waits. | `{connector}` |
| `GET /v1/cloud` | | `{state}`, which is `not_configured`, `signed_out`, or `signed_in`. With `signed_in` comes `account`, with the plan, the quota, and the boxes. |
| `POST /v1/cloud` | `{kind, ...}`. `kind` is `sign_up`, `sign_in`, `sign_out`, `choose_plan`, `manage_billing`, `create_box`, `open_box`, `restart_box`, or `delete_box`. | `{view, open}`. `view` is the answer of `GET /v1/cloud`, and `open` is a page for the browser, or `null`. |
| `GET /v1/byo-boxes` | | `{clouds}`, each with its regions, sizes, prices, and a `status` of `no_token`, `ready` with its `boxes`, `error` with a `message` when the cloud does not list the boxes, or `keychain_error` with a `message` |
| `PUT /v1/byo-boxes/:cloud/token` | `{value}` | `{cloud}`. The daemon saves the token only if the cloud accepts it. |
| `DELETE /v1/byo-boxes/:cloud/token` | | `{cloud}`. The boxes keep running, and keep costing money. |
| `POST /v1/byo-boxes/:cloud/boxes` | `{name, region, size, tailscaleKey?}` | 201 and `{box}`. Hetzner needs the `tailscaleKey`. |
| `POST /v1/byo-boxes/:cloud/boxes/:box/start` | | `{box}` |
| `POST /v1/byo-boxes/:cloud/boxes/:box/stop` | | `{box}` |
| `POST /v1/byo-boxes/:cloud/boxes/:box/connect` | | `{connection}`, with a `desktopUrl` that works for 10 minutes, and the `address` and `token` for the iPhone app in `phone` |
| `DELETE /v1/byo-boxes/:cloud/boxes/:box` | | `{removed}`. Deletes the files in the box too. |
| `GET /oauth/callback` | | A page that says whether the sign-in worked |

### Live view

`GET /v1/browser/bots/:bot/stream` sends an event `view` when something changes. A slow reader misses pictures, but always gets the newest one.

| `kind` | Meaning |
|---|---|
| `missing` | The daemon found no Chromium |
| `closed` | The Bot has no page open |
| `page` | `page`, `url`, `title`, `canGoBack`, `canGoForward`, and `image`, a JPEG picture as Base64. `width` and `height` are the size of the page in its own pixels. |

An `action` has one of these forms. A place is in the pixels of the page.

- `{kind: "open", url}`
- `{kind: "back"}`, `{kind: "forward"}`, or `{kind: "reload"}`
- `{kind: "click", x, y, count}`, with a `count` from 1 to 3
- `{kind: "scroll", x, y, deltaX, deltaY}`
- `{kind: "text", text}`, which goes into the field that has the focus
- `{kind: "key", key}`, such as `Enter`, `Tab`, `Backspace`, or `ArrowDown`

The daemon answers 409 if the action does not work, for example because another page is open now.

### Provider accounts

An account exists only while there is a sign-in or an API key for it. A provider without one has no entry in `accounts`.

`GET /v1/providers` lists each account's `provider`, `id`, `label`, `isDefault`, `isNew`, `key` status and `login` state. The sign-in or API key that the computer itself has uses the ID `primary`. Its label says where it comes from until you rename it: `This computer`, `Saved key` or the name of the environment variable. Additional accounts have UUIDs. An account with `isNew` is still signing in for the first time, so it does not count yet. agentd drops it when you cancel the sign-in or agentd stops.

Set `selection.account` to an ID to pin that account. Omit it to follow the provider's default, which also supplies the model list. The first account becomes the default. When the default goes away, the next account takes its place.

`connected` names the providers that can take a message: they have an account, or they need none and list a model. `setAside` names the providers whose own sign-in or key on this computer you removed from Skydocked.

`claude auth status` and `codex login status` report a sign-in for as long as one is saved, also when the provider no longer accepts it. Such an account stays in the list, and the next turn fails with [`access`](#events).

Send one of these actions to `POST /v1/providers/:provider/accounts`.

- Add an API key with `{action: "add", value}` or start a sign-in with `{action: "add", method}`. A `label` is optional, and agentd picks a free one without it. Use a method listed by the CLI, either `browser` or `device`.
- Rename an account with `{action: "rename", id, label}` or set the default with `{action: "default", id}`.
- For an additional account, replace its key with `{action: "replace", id, value}` or reconnect its CLI with `{action: "login", id, method}`. Use `{action: "status", id}`, `{action: "submit", id, code}` or `{action: "cancel", id}` to manage that sign-in.
- Remove an account with `{action: "remove", id}`. First cancel any pending sign-in. Requests pinned to a removed account fail until you choose another account.
- Removing `primary` deletes a key that Skydocked saved. A CLI stays signed in and an environment variable stays set, and Skydocked stops using them. Use them again with `{action: "restore"}`.

### Installations and sessions

An installation has a `state` of `pending`, `completed`, `failed`, `cancelled`, or `timed_out`, an `error`, and the last 8 KB of `output`. `POST /v1/providers/:provider/install` runs the command that `GET /v1/providers` shows in `install.command`. For a CLI, that command is `npm install --global --prefix ~/.local` with one package, and it never uses `sudo`. A coding agent goes into the home of agentd instead.

A session has a `status` of `idle`, `running`, or `waiting_approval`. A `decision` is `approve` or `deny`.

A question card has a `state` of `pending`, `answered`, or `dismissed`. An option has a `style` of `default`, `primary`, or `danger`, and `select` is `single` or `multiple`.
An answer is `{questionId, optionIds?, custom?}`. Send one for each question. `custom` is text of up to 2,000 characters, for a question with `allowCustom`.
An `id` is 1 to 64 letters, digits, `_`, or `-`.
`ask_question` ends the turn. The answer starts the next turn, and its `turn_started` event has the settled card in `card`.
The first answer counts. A later one changes nothing and gets the settled card back.
While the session works on another message, the answer is refused with 409.
A routine's run that asks a question is `completed`, so the routine keeps its schedule while the card waits.

These errors have a specific meaning:

| Status | Meaning |
|---|---|
| 400 | The body, the schedule, the skill, or the path is not valid, or the memory is full or looks like a secret. |
| 401 | The token is wrong, the `Host` header is not `127.0.0.1` or `localhost` with the daemon's port, or the nonce of an identity check is not valid. |
| 404 | There is no such endpoint, session, waiting call, job, routine, memory, skill, connector, preset, room, Bot, background worker, or draft card. |
| 409 | The session is still busy, a draft card has changed since the user saw it, the last run of the routine is still active, the call was already decided the other way, `mcpServers` already uses the name, a chat has an open call to the connector, no sign-in is waiting, an installation of the CLI is already running, no installation is running to cancel, or a new skill has the slug of another one. |
| 413 | The body is too large. |
| 502 | The sign-in of a connector could not start, or the model gave no answer about the screenshot. |

Send the same `turnId` again when you retry a message. The daemon starts the turn only once.

### Identity check

`endpoint.json` stays on disk after the daemon stops, so another program can listen on the port it names. Check the daemon before you send the token:

1. Send `GET /identity?nonce=<nonce>` without the token. The nonce is 32 new random bytes, as 64 lowercase hex digits. The request can have no other parameter.
2. Calculate the HMAC-SHA256 of `<nonce>:<port>`. The key is the text of the `token` file, without surrounding whitespace. The port is the one you connected to.
3. Compare the result with the reply, which is 64 lowercase hex digits and nothing else. If they differ, do not send the token.
4. Send the token on the same connection. The daemon keeps it open for 60 seconds after the reply.

`agentctl` does this for each connection.

### Draft & Send cards

A Bot calls `draft_external_message` to write an email or a Slack message for the user. The call makes a card, and its result names the card in `draftCard`.
The tool can only make a card. The Send button calls `POST /v1/draft-cards/:id/send` for the original message. A Gmail follow-up requires separate review and a `send` action on `POST /v1/draft-cards/:id/follow-up`.

A card has a `draft`, a `state`, a `revision` that grows with every change, an `error`, `unconfirmed`, and the time in `sentAt`.

| State | Meaning | What can follow |
|---|---|---|
| `pending` | The user can edit it | `sending`, `discarded` |
| `sending` | One send is under way | `sent`, `failed` |
| `failed` | It was not sent. With `unconfirmed`, nobody knows whether this try or an earlier one was sent. `error` says why. | `sending`, `discarded` |
| `sent` | The service accepted it | |
| `discarded` | The user discarded it | |

A send names the `draft` and the `revision` that the user saw. The daemon moves the card to `sending` only if that revision is still the newest. A second click or a repeated request therefore sends nothing, and the reply is the card as it is now, or the status 409 if the card is still open but has changed.
A send without an answer, such as after a crash or a lost connection, becomes `failed` with `unconfirmed`. For Gmail, the user can check the Sent folder and choose to send again. For Slack, the card links to the conversation for the user to check and prevents a second send from that card.
A draft with a missing or wrong recipient, or without a message, gets the status 400 and stays as it is.
Gmail and Slack use connections from Connect apps. Slack cards list connected workspaces in `slackWorkspaces`. Review resolves the workspace and channel and saves them in `slackDelivery` alongside the exact draft. For a reply, the Slack app must be able to read the thread's first message in that channel. Edits clear the review. Send requires the reviewed revision and checks the destination and thread again. A successful Slack send records the message timestamp and link in `slackDelivery`.
Reviewing a Slack draft addressed to a person requires the bot's `im:write` scope so Skydocked can resolve the direct conversation before sending.

### Point & Chat

`image` is `{"mediaType": "image/jpeg", "data": "<base64>"}`. The daemon passes the image to the model provider and does not store it, the question, or the answer.
The provider must accept images. `grok-cli` does not, because the Grok program takes an image only as an argument, which other programs on the computer can read. `selection` is `{provider, model?, effort?, account?}`, and the daemon uses its configured provider without it.

`annotations` has up to 12 drawings. The daemon checks each one, leaves out those that are not valid, and counts them in `dropped`.
Positions are fractions of the image, from 0 to 1, so they fit at every display scale.

| `kind` | Fields |
|---|---|
| `pointer` | `x`, `y`, `label`, `color` |
| `circle` | `x`, `y`, `radius` (a fraction of the width), `label?`, `color` |
| `box` | `x`, `y`, `width`, `height`, `label?`, `color` |
| `arrow` | `from`, `to`, `label?`, `color` |
| `freehand` | `points`, `color` |
| `card` | `x`, `y`, `step?`, `title`, `body`, `color` |
| `model3d` | `x`, `y`, `title`, `caption?`, `parts` |

A `color` is `accent`, `red`, `orange`, `amber`, `green`, `teal`, `blue`, `purple`, or `pink`.
A part of a model is a `box`, `sphere`, `cylinder`, `cone`, `pyramid`, or `torus` with a `size` and a `position`, or a `mesh` with `vertices`, `edges`, and `faces`.

### Uncertain Gmail sends

If Gmail could not confirm a send, check the Sent folder for that account. Discard the draft if the message is there. Skydocked asks you to confirm the message is missing before you can retry on desktop.

### Routines

To avoid overwriting another edit, keep the exact `updatedAt` string from the routine you opened with `GET /v1/routines/:id`. For an edit, pause or resume, include it as `baseUpdatedAt` in the PATCH body, for example `{"paused":true,"baseUpdatedAt":"2026-12-20T12:00:00.000Z"}`. For DELETE, URL-encode it in the query, for example `?baseUpdatedAt=2026-12-20T12%3A00%3A00.000Z`.

Omitting the version makes the write unconditional. On a version conflict (HTTP 409), reload the routine and reconcile your changes or confirm that you still want to delete it before retrying with the fresh version.

A routine sends its `prompt` to a new session each time it runs. Its `schedule` has one of three shapes:

- `{"kind": "cron", "expression": "0 9 * * 1-5", "timezone": "Europe/Berlin"}`. The default time zone is the daemon's.
- `{"kind": "interval", "everySeconds": 3600}`. The interval is from one minute to one year.
- `{"kind": "event", "source", "filter", "cooldownSeconds", "maxRunsPerHour"}`. See [Triggers](#triggers).

A paused routine has a `nextRunAt` of `null`. Pausing does not stop an active run.
A routine on a schedule has one active run at most. A slot that comes due during a run is skipped, and `POST /v1/routines/:id/run` answers 409.
When the daemon was down for several slots, the routine runs once, for the latest one.
Deleting a routine stops its active run and deletes its history. The sessions of its runs stay.

A run has an `outcome` of `running`, `waiting_approval`, `completed`, `stopped`, or `failed`.
A run asks for approval like any other session. To stop a run, send its `id` as the `turnId` to `POST /v1/sessions/:id/stop`, with the run's `sessionId` in the path.

#### Routine suggestions

In the main desktop window, go to Settings > General > Routines and turn on Suggest routines. Try asking “Show my open tasks” or “What's on my calendar today?” after connecting Google. When the Bot completes a single matching read, Skydocked can offer a Friday task review or a weekday agenda. Review the schedule, upcoming runs, instructions, Google account, permitted read and scheduled model before saving. A suggestion expires after ten minutes.

Skydocked can also suggest the time you usually check. It looks for three checks within a 90-minute band on consecutive days, consecutive weekdays or the same weekday in three consecutive weeks. The checks must use the same Bot, account, source and time zone. Skydocked offers at most one draft per Google account per local day. It skips matching saved and paused routines.

The daemon uses a 21-day window of read metadata. It makes no extra Google or model request to find a pattern. Turning suggestions off clears that history and open offers. Saved routines keep running. Use Reset dismissals to allow previously dismissed suggestions again.

Scheduled reads need a supported API provider. Each run can use the provider's paid model and may wait for approval. Editing the instructions cannot add tools or change the Google source. If Skydocked pauses a routine after a connection or model change, open the routine editor, review the access details, choose Update access, then Resume. A move to [Skydocked Home](skydocked-home.md) keeps the history but leaves Google access on the original device.

### Triggers

A trigger is a routine whose `schedule` has the kind `event`. Its `source` is one of these:

| Source | What starts it |
|---|---|
| `{"kind": "webhook", "signing": "standard"}` | A request that is signed as [Standard Webhooks](https://www.standardwebhooks.com) describes |
| `{"kind": "webhook", "signing": "github"}` | A request with GitHub's `X-Hub-Signature-256` header, from a GitHub webhook with the content type `application/json` |
| `{"kind": "github", "repository": "owner/name", "topics": [...]}` | `pull_request` (opened, closed, merged), `ci_failure`, `issue` (opened), or `mention` (somebody else names you) |
| `{"kind": "gmail", "account": "<id>"}` | New mail in the inbox of a connected Google account |

The daemon reads GitHub and Gmail once a minute with the sign-ins from **Connect apps**, so those two need no public address. After an error it waits longer each time, up to 15 minutes. A new or resumed trigger starts from that moment, and does not fire for older items. An item whose time has no part of a second counts as new for that whole second, so one from just before that moment can still fire. A change of only the topics or the filter keeps its place.

`ci_failure` finds the runs that have failed at the moment the daemon reads GitHub. It can miss two kinds of failure:

- A failed run that somebody starts again before the daemon reads it. The daemon then sees only the result of the new attempt.
- An older run that is started again and fails, in a repository with more than 1,000 failed runs in 65 days. GitHub lists only the newest 1,000.

To get every failed attempt, use a GitHub webhook that sends `workflow_run` events, with these conditions in `filter`: `type` is `workflow_run`, `$.action` is `completed`, and `status` is `failure`. The webhook needs a public address, and GitHub does not send a delivery again by itself if the daemon is down.

An event passes these checks in this order. No model sees an event that fails one.

1. **Seen before.** Each event starts a trigger once. The daemon remembers events for 90 days.
2. **Paused.** The event is logged and dropped.
3. **Filter.** Every condition in `filter` must hold. A condition is `{path, op, value}`. The `path` is `type`, `sender`, `repository`, `branch`, `status`, or a JSON path such as `$.data.items[0].name`. The `op` is `is`, `is_not`, `contains`, or `matches`, which takes a regular expression. The first three ignore case.
4. **Cooldown.** The event is dropped if a run started less than `cooldownSeconds` ago. The default is 0.
5. **Hourly cap.** The event is dropped if `maxRunsPerHour` runs started within an hour. The default is 10, and the most is 60.

The event log keeps the 200 newest events of a trigger with their `outcome`: `matched`, `filtered`, `cooldown`, `rate_limited`, or `paused`. It keeps payloads of up to 32 KB. Repeats are not logged.

Two events can run at the same time, because each one starts its own session.

A sender filter is not proof of who sent something. Anybody can write any name in the `From` line of a mail.

GitHub's signature has no time in it. If somebody may have copied a signed request, rotate the secret, because the daemon takes that request again after 90 days.

#### Receive webhooks

`agentd` listens only on this computer. To receive webhooks, put it behind something that the internet can reach, and expose only `/hooks`. With [Tailscale Funnel](https://tailscale.com/kb/1311/tailscale-funnel):

```sh
tailscale funnel --bg --set-path /hooks http://127.0.0.1:7717/hooks
```

Then set `publicUrl` in `config.json` to the address that Funnel prints, without `/hooks`, and restart the daemon. For a Skydocked Cloud Box, use the address of the box.

### Notifications

The daemon tells each registered iPhone about a reply, a turn that failed, and a card that needs approval. It drops the message for a Bot in `mutedBots`. During `quietHours` it holds every message back. When they end, it sends a single held message as it is, and several as one `summary`, without the cards that were decided meanwhile.

A scheduled run whose whole reply is `Nothing to report.` sends no message, unless one of its steps failed. A routine that fails again for the same reason sends no second message. A Bot is the `persona` of a session, or the routine that started it, or the session itself if it has neither.

The daemon tries these channels in order, and takes the next one when a channel fails:

1. `apns`, if `apns.json` is valid and the phone sent a push token.
2. `webhook`, if the phone has the address of an [ntfy](https://ntfy.sh) topic. The daemon publishes JSON to that server.
3. `local`. The daemon keeps the newest 50 messages until the phone collects them.

`apns.json` has `keyFile`, `keyId`, and `teamId`, and optionally `bundleId` and `environment`, which is `production` or `development`. If it cannot be used, the daemon logs why and goes on without APNs.

| Request | Body | Reply |
|---|---|---|
| `GET /v1/notifications` | | `{devices}`. A device never shows its push token. |
| `PUT /v1/notifications/devices/:id` | `{apnsToken?, webhook?, mutedBots?, quietHours?, showPreview?}`. `:id` is a UUID that the phone makes. `quietHours` is `{start, end, timezone}`. A missing field goes back to its default. | `{device}`, with the `channel` it uses |
| `DELETE /v1/notifications/devices/:id` | | `{removed}` |
| `POST /v1/notifications/devices/:id/test` | | `{channel}`. Ignores mutes and quiet hours. |
| `POST /v1/notifications/devices/:id/collect` | `{shown?}`, the `entry` ids of the messages that the phone showed | `{waiting}`, without the cards that were decided |
| `GET /v1/notifications/bots` | | `{bots}`, the 200 that were active last, each with its newest `sessionId` |
| `GET /v1/notifications/bots/:id` | | One Bot |
| `GET /v1/notifications/cards/:id` | | `{sessionId}`. `:id` is `<sessionId>.<callId>`, as in `orbit://card/<id>`. |

### Calls

A client that recognizes and speaks by itself uses these requests. The daemon never sees sound.

| Request | Body | Reply |
|---|---|---|
| `POST /v1/sessions/:id/voice-calls` | `{voiceCall, selection?, persona?}`. `voiceCall` is `standard` or `offline`. | 201 and `{callId}`. Ends an earlier call in the same chat. |
| `POST /v1/voice-calls/:call/turns` | `{turnId, text, heard?, joins?, aside?}`. `heard` is what the caller heard of an answer they interrupted. `joins` says that `text` replaces the last message, because the caller only went on. `aside` asks something else while a tool runs or an approval card waits. | 202. Reusing a turn ID in the same call acknowledges the earlier request without interrupting any answer. A new ID stops an answer that still runs. With `aside`, the tool or the card stays, and the Bot answers next to it without tools. The request that runs the tool gets these words before its next step, so that it can act on them. Without `aside`, 409 while an approval card waits. |
| `GET /v1/voice-calls/:call/stream?after=` | | Server-sent events, each with a number `n`: `say` with a finished sentence, `waiting` for an approval, `acting` while a tool runs, `resumed` and `ended`. A call ends when nobody has listened for 20 seconds. |
| `POST /v1/voice-calls/:call/end` | | `{result: "ended"}`. Open requests go on. Stop one with `POST /v1/sessions/:id/stop` and the `turnId` of its `call_task`. |
| `GET /v1/voice-calls/:call/report` | | `{state: "ready", text}`, `{state: "writing"}` or `{state: "failed", reason}`. A failed report is tried again. |

A finished call adds `call_ended` and then `call_report` to the events of the chat. The text of the report is only in the last request.

Work that outlives the call adds two more events between them. `call_task` is `{callId, turnId}`. `call_result` is `{callId, turnId, status, reason, text}`, with the whole answer in Markdown. `status` is `completed`, `failed` or `cancelled`, and `text` is empty when there is nothing to say.

The channel below carries raw sound instead.

`GET /v1/sessions/:id/call` opens a WebSocket, with the same token in the `Authorization` header.
Both sides send sound in binary messages of up to 64 KiB: 24 kHz mono samples of 16 bits, little-endian.
No voice engine answers calls yet. The daemon sends the sound back, so a client can test its connection.

A session has one call. A new call replaces the old one.
The daemon sends a ping every 10 seconds, and ends a call that leaves two of them unanswered and sends no sound. It also ends a call when 4 MiB of sound wait to be sent.

| Close code | Meaning |
|---|---|
| 1001 | The daemon is stopping |
| 1003 | A message was not binary, or held half a sample |
| 4000 | The session has a newer call |

### Weekly limits

A limit is a number of tokens that a Bot or a routine can use on hosted models from Monday at midnight, local time. It counts what **Settings > Usage** shows, estimates included. A Bot's limit includes its routines, background workers and seats in rooms. Calls to a model that Ollama runs on this computer are free and never count. An Ollama at another address counts. After you change that address, the calls of the week are counted by the new one.

The daemon checks the limit before each model call and each approval review. A call that is already running finishes, so parallel chats can each go over by one call. When the limit is used up, the daemon records `limit_reached`, and the Ollama model that you chose runs the rest of the turn. Without a model, or when Ollama cannot take over, the turn fails with the reason. It never goes back to the hosted model.

- The model must run on this computer. The daemon refuses Ollama cloud models and a server at another address.
- The local model gets the full prompt. The daemon asks Ollama for a context of 16,384, 32,768 or 65,536 tokens, up to what the model supports, and forbids it to cut the prompt. A chat that adds more than 16,000 tokens to the instructions and tools is summarized first at the start of a turn, and so is one that Ollama refuses as too long.
- In a chat that used several provider accounts, the local model sees only what the account that it replaces could see.
- After a limit, no hosted model and no stand-in approves an action. It waits for you, unless the reviewer that you chose in **Permissions** also runs on this computer. Your rules and **Run everything** still apply.
- After a limit, no hosted model and no stand-in checks a fact either. The Bot can no longer share it, two facts that disagree both stay, and a lookup in an earlier chat finds no answer. The same reviewer exception applies.
- A new prompt can take minutes on a computer without a graphics card.

Limits do not cover screen questions, computer use, dictation cleanup, meeting notes, Bots on a cloud computer, or Skydocked Home.

### Events

Each SSE message has the event's `seq` as its `id`, its kind as its `event`, and the whole event as its `data`.
To continue after a lost connection, send the last `seq` in the `Last-Event-ID` header or in the `after` parameter.
The daemon sends a comment every 15 seconds to keep the connection open.

| Kind | Written when |
|---|---|
| `session_created` | A session starts. |
| `segment_started` | The daemon fixes the system prompt and the tool list for the following model calls. |
| `turn_started` | A message arrives. `from` names the teammate or the background worker that wrote it. The reviewer uses only turns marked `userStarted` without a `from` field. |
| `turn_steered` | A background worker gets new instructions while it works. |
| `review_started` | The daemon starts checking one or more proposed actions for this turn. The chat shows “Checking…”. |
| `assistant_message` | The model replies. The event names the provider and the returned model, and counts the tokens. |
| `tool_call` | The model asks for a tool. |
| `waiting_approval` | The call needs your decision. |
| `approval_decided` | You approve or deny the call, or the daemon records an automatic approval. |
| `tool_started` | The tool is about to run. |
| `tool_result` | The tool ends. The status is `ok`, `error`, `denied`, or `interrupted`. |
| `limit_reached` | A Bot or a routine used up its weekly limit. It names the limit, the local model that runs the rest of the turn, and the provider and account that it replaces. |
| `request_rejected` | The model API rejects a request, for example because the conversation is too long. The next turn starts with a summary. |
| `turn_ended` | The turn ends. The status is `completed` or `failed`. `access` is there when only a sign-in or another key can help. Its `trouble` is `no_account`, `sign_in` or `api_key`, and it names the `provider` and the `account`. |

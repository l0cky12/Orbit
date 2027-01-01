# Provider accounts on this computer

Open **Settings → Providers → Add provider**. Search for the product or model family, select a provider, name the account and choose an authentication method. For example, search for **Codex**, select **OpenAI** and enter **Work**. A working Codex CLI offers browser and device sign-in. An OpenAI API key uses the API adapter and separate metered billing. If the CLI is missing, use its setup link to review the installation. Existing quick sign-in and key controls remain available.

Use **Add named account** to repeat setup. Expand an account to rename it, test an API connection, replace a key, reconnect a supported sign-in, or remove it. In a chat, open the model picker and choose the provider, then its **API account**. In Bot settings, open **Model** and choose the corresponding API account. Select a model to pin both the account and model. Browsing a second server requests its models without changing the default. Choose **Default** and then a model to follow future default changes. An unreachable account shows a retry action and keeps your saved selection.

## Ownership and recovery

The desktop uses the same local daemon for provider operations with Home sync connected, offline or disconnected. Provider access still requires the chosen service or local runtime. The separate [remote workspace](home-providers.md) uses the server's accounts and operator policy. Its gateway refuses custom destination overrides and the local connection test.

Each named API account keeps its identifier, label, default flag and optional compatible server URL in local account metadata. The existing encrypted provider key file and OS keyring protect newly saved keys. Existing environment keys and CLI profiles retain their previous behavior. New CLI sign-ins use separate local profiles. A provider, its credentials, installed executables, account identifiers and local paths do not travel in appearance sync. Configure the provider on each device. A missing or deleted pinned account requires selection of a new account.

Existing configuration files need no conversion. An OpenAI-compatible server in the configuration remains available alongside named servers. To change a named server's destination, add and test a separate account before retiring the old one. A keyless endpoint never inherits the configured server's secret. Once you add a key to a named server, it requires a key even if the save is interrupted or the encrypted file goes missing. Unlock the keyring and replace the key on that account to resume. An interrupted initial CLI sign-in must be started again. New custom endpoints require this version of the daemon. Avoid editing accounts with an older daemon that does not preserve endpoint fields.

## Support matrix

These rows describe supported adapters. Integration tests use isolated local HTTP services or CLI fixtures. No paid account, subscription entitlement or live hosted completion was verified for this change.

| Search terms | Runtime and authentication | Constraints |
| --- | --- | --- |
| OpenAI, Codex, ChatGPT | Codex CLI browser or device sign-in, OpenAI API key | API and CLI accounts are distinct |
| Anthropic, Claude | Claude Code browser sign-in, Anthropic API key | Existing local profiles can also supply credentials |
| Google, Gemini | Gemini API key, Gemini CLI via ACP with Google sign-in | Install the CLI for sign-in |
| Z.ai, GLM | Z.ai API key, GLM Agent via ACP | Agent requires its own installation |
| OpenRouter | API key | User model list may include input and output prices |
| xAI, Grok | Grok CLI device sign-in, xAI API key | CLI and API routes are independent |
| GitHub Copilot | ACP agent with GitHub sign-in | Requires agent installation and provider access |
| OpenCode | OpenCode CLI device sign-in, OpenCode Zen API key | The CLI can also expose models without sign-in |
| DeepSeek, MiniMax, Qwen, Groq, Together AI, Fireworks AI | Hosted API keys | Each uses its own base URL and credentials |
| Mistral, Moonshot, Kimi | Hosted API keys, Mistral Vibe or Kimi Code via ACP | The ACP agents advertise their own authentication |
| Ollama | Local server or separate Ollama Cloud key | Local models need a running Ollama installation |
| LM Studio, custom | OpenAI-compatible server URL, optional API key | Requires model listing and compatible chat completions. Example URL is http://localhost:1234/v1 |
| Meta, Cohere, Perplexity, Cerebras, Hugging Face, NVIDIA, Vercel, DeepInfra, SambaNova, Nebius, Novita AI, SiliconFlow, Chutes, Requesty, Venice, Poe, Upstage, StepFun | Hosted API keys | Only models returned by the service are listed |

The [hosted catalog](../src/hosted-providers.ts) defines the 32 built-in compatible services. The [bundled ACP registry](../src/acp/agents.json) describes agent installation and authentication. The [adapter and price matrix](home-providers.md#adapter-and-price-matrix) lists the sources for the metered examples shown in Providers. The offline browser sample includes the hosted names and key identifiers, checked against the daemon catalog. It discards entered keys and cannot test a real server.

## What verification means

**Verify and save** requests the model list with the proposed key, bypassing cached results. A failed request leaves the account unsaved. **Test connection** checks the selected account without changing the default. Public lists alone cannot establish access to a paid model. For known services with public lists, the existing adapter also checks rejection of a request for a nonexistent model. Some services defer key validation until a real chat. Local compatible servers may return an empty list when no model is loaded.

Use HTTPS except on loopback. Never put credentials in a URL. The daemon rejects user information, queries and fragments, does not follow redirects, and accepts a destination override only for a compatible server. The URL path is ordinary metadata. Only enter a key intended for that server.

The US monthly examples displayed in Settings were checked on 2027-01-01 against [ChatGPT](https://chatgpt.com/pricing/), [Claude](https://claude.com/pricing) and [GitHub Copilot](https://github.com/features/copilot/plans). Plan eligibility, taxes and regional pricing depend on the provider. The interface links to [OpenAI](https://openai.com/api/pricing/), [Gemini](https://ai.google.dev/gemini-api/docs/pricing) and [OpenRouter](https://openrouter.ai/models) for API prices. OpenRouter rates come from its [model metadata](https://openrouter.ai/docs/guides/overview/models) in USD per token, converted to USD per million tokens. Missing or malformed rates are omitted. Other charges may apply. See [LM Studio compatibility](https://lmstudio.ai/docs/developer/openai-compat) for the local server workflow.

## Regression checks

- Run `npx vitest run test/provider-accounts.test.ts test/api-models.test.ts test/home-gateway.test.ts --maxWorkers=1 --maxConcurrency=2` for daemon integration, key rejection, restart, pinned requests, gateway permissions and prices.
- From the app directory, run `node --test test/providers.test.mjs` for account state, older daemon compatibility and catalog parity.
- Run `app/.agents/skills/verify/run doctor`, then `app/.agents/skills/verify/run providers` and `app/.agents/skills/verify/run smoke` for simulated browser journeys. These cover keyboard focus, long names, multiple accounts, switching, catalog search and mobile-width custom setup.
- Run `npm run verify:home-parity` with the [native test dependencies](../app/.agents/skills/verify/features/home-parity.md). Add Work before enrollment and Personal while connected. Each loopback endpoint accepts only its own synthetic key. Verify discovery during an outage and after restart, and confirm that neither account appears on the other computer.

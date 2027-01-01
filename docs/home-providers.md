# Providers in a remote workspace

Connecting **Home sync** keeps provider execution, accounts and credentials on this computer. See [local provider setup](provider-parity.md) to configure a provider, including a custom compatible endpoint, with or without sync. The server restrictions below apply when working directly in a remote workspace.

In **Settings → Providers**, choose **Add provider** to expand the catalog and focus search. Try `Codex`, `Google`, `Open Router`, `GLM`, `Kimi` or `ACP`. Open a provider and give the new account a name such as Work. Choose the sign-in method the runtime offers or choose **Add API key**, enter a name and key, and save. Leaving a name blank keeps automatic naming. Names can contain up to 60 characters.

**Check again** refreshes the directory. A saved key alone does not establish access. Model lists can be public or cached. Check for an error, choose the model and account in the composer, then send a test message. This may incur charges. **Set default** changes which account supplies that runtime’s model list. A conversation or Bot with an explicit account keeps using its own selection. Models that another account alone can access may require changing the default to discover them.

## Placement and upgrades

- Local Skydocked uses the computer running agentd. A custom ACP program can be added only there.
- A private Home starts with read-only provider settings. Its directory now remains searchable. To enable account management, follow the [operator instructions](skydocked-home.md#providers-on-a-private-home). Only devices and servers you trust should share an account.
- A managed Home supports API keys. An operator can enable CLI sign-ins in the Home image. Device authentication or a browser code returned to the app must work across computers. Installing or changing custom programs is unavailable.
- Local keys and CLI profiles stay on the original computer. No account schema changes are required. A daemon without the account API retains single-account controls and search. Upgrade the daemon to add named accounts.
- A remote workspace requires operator configuration for an OpenAI-compatible service such as LM Studio. On the machine running agentd, add an entry such as `{"kind":"openai-compatible","baseURL":"http://127.0.0.1:1234/v1","model":"your-loaded-model"}` to `providers` in `config.json`, then restart agentd. Use the model ID advertised by the server. For a keyed endpoint set `apiKeyName` to a dedicated variable name and add the key in Providers. Never put credentials in the URL. Loopback points to the machine running agentd. Remote addresses require HTTPS.

## Adapter and price matrix

This table describes the paths implemented in Skydocked. A subscription entry means the corresponding CLI handles sign-in. The provider decides whether a plan entitles the user to a model. API keys have separate billing. Standard example prices are USD per million tokens, in **input / output / cached input** order, checked on December 31, 2026. Cache writes, tools, other context lengths, tiers, hosts and account terms can change the bill. Unknown means no verified rate is displayed.

| Provider | Authentication | Subscription | API key | Models | Pricing | Verification |
|---|---|---|---|---|---|---|
| [OpenAI](https://developers.openai.com/api/docs/pricing) / [Codex](https://developers.openai.com/codex/auth/) / ChatGPT | Codex browser or device, API | ChatGPT CLI | Yes | CLI and API lists | GPT-6.3 Astra ≤272k input, 8 / 40 / 0.40 | API integration, CLI simulated |
| [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) / [Claude](https://code.claude.com/docs/en/authentication) | Claude Code browser and returned code, API | Claude CLI | Yes | CLI and API lists | Opus 5.6, 4 / 20 / 0.20 | Simulated subscription and API |
| [Gemini](https://ai.google.dev/gemini-api/docs/pricing) | Google API, optional Gemini CLI via ACP | No plan assumed | Yes | Google API list | Carbon paid, 4 / 20 / 0.20 | Simulated |
| [Z.ai](https://docs.z.ai/guides/overview/pricing) | API | — | Yes | GLM | GLM-5.4, 1.40 / 4.40 / 0.26 | Simulated |
| [OpenRouter](https://openrouter.ai/docs/api/reference/authentication) | API | — | Yes | Routed model IDs | Unknown | Simulated |
| [xAI](https://docs.x.ai/developers/models) / Grok | Device or API | Grok CLI | Yes | CLI and API lists | Unknown | Simulated |
| [GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli) | ACP agent sign-in | GitHub account | No direct adapter | Agent handshake | Unknown | Live sign-in unverified |
| [OpenCode](https://opencode.ai/docs/zen/) | Device or Zen API | CLI account | Yes | CLI and API lists | Unknown | Simulated |
| [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing) | API | — | Yes | API list | Peak and off-peak vary | Simulated |
| [Mistral](https://docs.mistral.ai/) | API | — | Yes | API list | Unknown | Simulated |
| [Moonshot](https://platform.moonshot.ai/docs/pricing/chat) | API | — | Yes | Kimi | Unknown | Simulated |
| [MiniMax](https://platform.minimax.io/docs/pricing/overview) | API | — | Yes | API list | M4 official hosting, 0.80 / 3.10 / 0.05 | Simulated |
| [Qwen](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope) | DashScope API | — | Yes | Regional API list | Unknown | Simulated |
| [Groq](https://console.groq.com/docs/overview) | API | — | Yes | API list | Unknown | Simulated |
| [Together AI](https://docs.together.ai/docs/openai-api-compatibility) | API | — | Yes | API list | Unknown | Simulated |
| [Fireworks](https://docs.fireworks.ai/getting-started/quickstart) | API | — | Yes | API list | Unknown | Simulated |
| [Ollama](https://docs.ollama.com/api/openai-compatibility) | Local server or hosted API | — | Cloud or keyed server | Installed or hosted list | Unknown | Simulated |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) and other compatible servers | Operator config | — | Optional | Endpoint model IDs | Unknown | Compatible adapter simulated, LM Studio unverified |

Additional hosted adapters include Meta, Cohere, Perplexity, Cerebras, Hugging Face, NVIDIA, Vercel, DeepInfra, SambaNova, Nebius, Novita, SiliconFlow, Chutes, Requesty, Venice, Poe, Upstage and StepFun. [The daemon catalog](../src/hosted-providers.ts) owns their addresses and key names.

## Reproduce

- `npm run verify:live -- provider-accounts` drives the built app against a disposable daemon. The native bridge, CLI and model provider are simulated. It checks the two named accounts, the selected default after restart, expired sign-in recovery, replies, removal, API-key replacement and redaction.
- `npm --prefix e2e test -- provider-directory.spec.ts` exercises keyboard search, account creation, switching and sign-in in the browser preview.
- `node tools/visual/home-settings.mjs provider` checks the built app with simulated Home responses, including read-only and writable deployments.
- `npx vitest run test/provider-accounts.test.ts test/providers.test.ts test/api-models.test.ts` checks the account and adapter paths. No paid service, subscription or live model entitlement was verified.

import { AnthropicProvider } from './anthropic.js';
import { claudeCli } from './claude-cli.js';
import { CliLogins, type LoginView } from './cli-login.js';
import { CliProvider, readStatus, type CliStatus, type CliTool } from './cli-provider.js';
import type { CliRunner } from './cli-runner.js';
import { codexCli } from './codex-cli.js';
import type { Config } from './config.js';
import { FakeProvider } from './fake.js';
import { GeminiProvider } from './gemini.js';
import { OpenAICompatibleProvider } from './openai-compat.js';
import type { ApiKey, Provider } from './provider.js';
import { CLI_KINDS, nativeEffort, publicEffort, selectionSchema, type CliKind, type Selection } from './selection.js';

type ProviderConfig = Config['provider'];
type Overview = { configured: Selection; cli: (CliStatus & { login: LoginView | null })[] };

const CLI_TOOLS: Record<CliKind, CliTool> = { 'claude-cli': claudeCli, 'codex-cli': codexCli };

export const findCliTool = (kind: string): CliTool | undefined => Object.values(CLI_TOOLS).find((tool) => tool.kind === kind);

function withChoice(config: ProviderConfig, { model, effort }: Selection): ProviderConfig {
  if (config.kind === 'fake') return config;
  if (config.kind === 'gemini') return { ...config, ...(model && { model }) };
  return { ...config, ...(model && { model }), ...(effort && { effort: nativeEffort(effort) }) };
}

export class Providers {
  readonly logins: CliLogins;
  readonly selection;
  readonly #config: ProviderConfig;
  readonly #key: ApiKey | undefined;
  readonly #runner: CliRunner;
  readonly #default: Provider;

  constructor(config: ProviderConfig, key: ApiKey | undefined, runner: CliRunner, override?: Provider) {
    this.logins = new CliLogins(runner);
    this.selection = selectionSchema([...new Set([config.kind, ...CLI_KINDS])]);
    this.#config = config;
    this.#key = key;
    this.#runner = runner;
    this.#default = override ?? this.#create(config);
  }

  resolve(selection: Selection | null): Provider {
    if (!selection) return this.#default;
    const { provider, model, effort } = selection;
    if (provider === this.#config.kind) return this.#create(withChoice(this.#config, selection));
    const tool = findCliTool(provider);
    if (!tool) throw new Error(`the provider ${provider} is no longer configured`);
    return new CliProvider(tool, this.#runner, { model, effort });
  }

  async overview(): Promise<Overview> {
    const config = { model: undefined, effort: undefined, ...this.#config };
    const configured = { provider: config.kind, model: config.model, effort: publicEffort(config.effort) };
    const cli = await Promise.all(Object.values(CLI_TOOLS).map(async (tool) => ({ ...(await readStatus(tool, this.#runner)), login: this.logins.view(tool) })));
    return { configured, cli };
  }

  #create(config: ProviderConfig): Provider {
    switch (config.kind) {
      case 'fake':
        return new FakeProvider();
      case 'anthropic':
        return new AnthropicProvider(config);
      case 'gemini':
        return new GeminiProvider(config, this.#key);
      case 'claude-cli':
      case 'codex-cli':
        return new CliProvider(CLI_TOOLS[config.kind], this.#runner, { model: config.model, effort: publicEffort(config.effort) });
      default:
        return new OpenAICompatibleProvider(config, this.#key);
    }
  }
}

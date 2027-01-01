// This entry point only configures OpenCode. OpenCode itself owns ACP stdin and stdout.
import { join } from 'node:path';

const executable = join(import.meta.dirname, 'opencode');
const config = {
  enabled_providers: ['loopback'],
  model: 'loopback/deterministic',
  small_model: 'loopback/deterministic',
  permission: 'deny',
  provider: {
    loopback: {
      npm: '@ai-sdk/openai-compatible',
      name: 'Loopback',
      options: { baseURL: process.argv[2] + '/v1', apiKey: 'synthetic' },
      models: { deterministic: { name: 'Deterministic' } },
    },
  },
};
process.execve(executable, [executable, 'acp'], {
  ...process.env,
  OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
  OPENCODE_DISABLE_AUTOUPDATE: '1',
});

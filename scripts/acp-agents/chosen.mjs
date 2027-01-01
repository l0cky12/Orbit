/**
 * The agents of the ACP registry that Skydocked offers. Each one was seen to work in the sandbox: its service refused a made-up key
 * or it showed a sign-in page. Claude, Codex, Grok and OpenCode are missing here because agentd supports them without ACP.
 *
 * `signIn` starts a sign-in through the protocol (`method`) or with a command of the agent (`command`).
 * `isRemote` means that the page works on another device, so it can also sign in a server.
 */
export const CHOSEN = {
  gemini: { brand: 'gemini', key: { variable: 'GEMINI_API_KEY', name: 'Gemini API key' }, signIn: { method: 'oauth-personal', domains: ['accounts.google.com'] } },
  'github-copilot-cli': { brand: 'github-copilot', signIn: { command: ['login'], domains: ['github.com'] } },
  'pi-acp': {
    name: 'Pi', description: 'A small coding agent. It answers through OpenRouter.', brand: 'pi', extraPackages: ['@earendil-works/pi-coding-agent@1.12.0'], key: { variable: 'OPENROUTER_API_KEY', name: 'OpenRouter API key' },
  },
  kilo: { brand: 'kilo', key: { variable: 'KILO_API_KEY', name: 'Kilo API key' }, worksSignedOut: true },
  goose: {
    name: 'Goose', description: 'An open source agent. It answers through OpenRouter.', brand: 'goose', key: { variable: 'OPENROUTER_API_KEY', name: 'OpenRouter API key' },
    env: { GOOSE_PROVIDER: 'openrouter', GOOSE_MODEL: 'openai/gpt-oss-120b', GOOSE_DISABLE_KEYRING: '1' },
  },
  'mistral-vibe': { brand: 'mistral', key: { variable: 'MISTRAL_API_KEY', name: 'Mistral API key' } },
  kiro: {
    name: 'Kiro', brand: 'kiro', key: { variable: 'KIRO_API_KEY', name: 'Kiro API key' },
    signIn: { command: ['login', '--use-device-flow'], domains: ['view.awsapps.com'], isRemote: true },
  },
  'factory-droid': { brand: 'factory', key: { variable: 'FACTORY_API_KEY', name: 'Factory API key' }, signIn: { method: 'device-pairing', domains: ['auth.factory.ai'], isRemote: true } },
  'kimi-code': { brand: 'moonshot', signIn: { command: ['login'], domains: ['www.kimi.ai', 'www.kimi.com'], isRemote: true } },
  auggie: { name: 'Auggie', brand: 'augment', signIn: { command: ['auth', 'login'], domains: ['auth.augmentcode.com'] } },
  'glm-acp-agent': { description: 'The GLM Coding Plan models of Z.ai', brand: 'zai', key: { variable: 'Z_AI_API_KEY', name: 'Z.ai API key' } },
};

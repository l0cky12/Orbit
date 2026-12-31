/** A service with the chat API of OpenAI. `name` and `brand` are what the provider list shows. */
type Hosted = {
  name: string;
  brand?: string;
  baseURL: string;
  keyName: string;
  /** Where its model list is, when that is not beside the chat API. */
  modelsURL?: string;
  /** Its model list needs no key, so only a chat request tells whether a key works. */
  hasOpenModelList?: true;
  /** It cannot tell a wrong key from a wrong model, so a key stays unchecked until the first message. */
  hidesBadKeys?: true;
  /** It always reports the tokens of a stream, and its API does not document `stream_options`. */
  hasNoStreamOptions?: true;
};

/** Each address answered a made-up key as this table says, on 2026-12-31. `scripts/hosted-providers/check.mjs` asks them again. */
export const HOSTED = {
  openai: { name: 'OpenAI', baseURL: 'https://api.openai.com/v1', keyName: 'OPENAI_API_KEY' },
  xai: { name: 'xAI', baseURL: 'https://api.x.ai/v1', keyName: 'XAI_API_KEY' },
  openrouter: { name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', keyName: 'OPENROUTER_API_KEY' },
  opencode: { name: 'OpenCode Zen', brand: 'opencode', baseURL: 'https://opencode.ai/zen/v1', keyName: 'OPENCODE_API_KEY' },
  groq: { name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', keyName: 'GROQ_API_KEY' },
  mistral: { name: 'Mistral', baseURL: 'https://api.mistral.ai/v1', keyName: 'MISTRAL_API_KEY', hasNoStreamOptions: true },
  deepseek: { name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', keyName: 'DEEPSEEK_API_KEY' },
  moonshot: { name: 'Moonshot AI (Kimi)', baseURL: 'https://api.moonshot.ai/v1', keyName: 'MOONSHOT_API_KEY' },
  zai: { name: 'Z.ai (GLM)', baseURL: 'https://api.z.ai/api/paas/v4', keyName: 'ZAI_API_KEY' },
  minimax: { name: 'MiniMax', baseURL: 'https://api.minimax.io/v1', keyName: 'MINIMAX_API_KEY' },
  qwen: { name: 'Qwen (Alibaba Cloud)', baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', keyName: 'DASHSCOPE_API_KEY' },
  meta: { name: 'Meta (Llama API)', baseURL: 'https://api.llama.com/compat/v1', keyName: 'LLAMA_API_KEY' },
  cohere: { name: 'Cohere', baseURL: 'https://api.cohere.ai/compatibility/v1', keyName: 'COHERE_API_KEY' },
  perplexity: { name: 'Perplexity', baseURL: 'https://api.perplexity.ai', modelsURL: 'https://api.perplexity.ai/v1/models', keyName: 'PERPLEXITY_API_KEY' },
  together: { name: 'Together AI', baseURL: 'https://api.together.xyz/v1', keyName: 'TOGETHER_API_KEY' },
  fireworks: { name: 'Fireworks AI', baseURL: 'https://api.fireworks.ai/inference/v1', keyName: 'FIREWORKS_API_KEY' },
  cerebras: { name: 'Cerebras', baseURL: 'https://api.cerebras.ai/v1', keyName: 'CEREBRAS_API_KEY' },
  huggingface: { name: 'Hugging Face', baseURL: 'https://router.huggingface.co/v1', keyName: 'HF_TOKEN', hasOpenModelList: true },
  nvidia: { name: 'NVIDIA', baseURL: 'https://integrate.api.nvidia.com/v1', keyName: 'NVIDIA_API_KEY', hidesBadKeys: true },
  vercel: { name: 'Vercel AI Gateway', baseURL: 'https://ai-gateway.vercel.sh/v1', keyName: 'AI_GATEWAY_API_KEY' },
  deepinfra: { name: 'DeepInfra', baseURL: 'https://api.deepinfra.com/v1/openai', keyName: 'DEEPINFRA_API_KEY' },
  sambanova: { name: 'SambaNova', baseURL: 'https://api.sambanova.ai/v1', keyName: 'SAMBANOVA_API_KEY', hidesBadKeys: true },
  nebius: { name: 'Nebius', baseURL: 'https://api.studio.nebius.com/v1', keyName: 'NEBIUS_API_KEY' },
  novita: { name: 'Novita AI', baseURL: 'https://api.novita.ai/openai/v1', keyName: 'NOVITA_API_KEY', hasOpenModelList: true },
  siliconflow: { name: 'SiliconFlow', baseURL: 'https://api.siliconflow.com/v1', keyName: 'SILICONFLOW_API_KEY' },
  chutes: { name: 'Chutes', baseURL: 'https://llm.chutes.ai/v1', keyName: 'CHUTES_API_KEY' },
  requesty: { name: 'Requesty', baseURL: 'https://router.requesty.ai/v1', keyName: 'REQUESTY_API_KEY' },
  venice: { name: 'Venice', baseURL: 'https://api.venice.ai/api/v1', keyName: 'VENICE_API_KEY', hasOpenModelList: true },
  poe: { name: 'Poe', baseURL: 'https://api.poe.com/v1', keyName: 'POE_API_KEY' },
  upstage: { name: 'Upstage', baseURL: 'https://api.upstage.ai/v1', keyName: 'UPSTAGE_API_KEY' },
  stepfun: { name: 'StepFun', baseURL: 'https://api.stepfun.ai/v1', keyName: 'STEPFUN_API_KEY' },
  'ollama-cloud': { name: 'Ollama Cloud', brand: 'ollama', baseURL: 'https://ollama.com/v1', keyName: 'OLLAMA_API_KEY', hasOpenModelList: true },
} as const satisfies Record<string, Hosted>;

/** agentd always read the keys of these from secrets.json. */
export const OWNS_FILE_KEY: ReadonlySet<string> = new Set(['openai', 'xai', 'openrouter']);

export type HostedKind = keyof typeof HOSTED;
export const HOSTED_KINDS = Object.keys(HOSTED) as HostedKind[];
export const hostedOf = (kind: string): Hosted | undefined => (Object.hasOwn(HOSTED, kind) ? HOSTED[kind as HostedKind] : undefined);

const OTHERS: Record<string, { name: string; brand: string }> = {
  anthropic: { name: 'Anthropic', brand: 'anthropic' },
  gemini: { name: 'Gemini', brand: 'gemini' },
  ollama: { name: 'Ollama', brand: 'ollama' },
  'openai-compatible': { name: 'OpenAI-compatible server', brand: 'openai-compatible' },
};
/** The company or product that people look for. Several ways to reach it share one row. */
export const labelOf = (kind: string): { name: string; brand: string } => {
  const hosted = hostedOf(kind);
  return hosted ? { name: hosted.name, brand: hosted.brand ?? kind } : (OTHERS[kind] ?? { name: kind, brand: kind });
};
/** The providers that take an API key and need nothing on the computer that runs agentd. */
export const KEY_PROVIDERS = [...HOSTED_KINDS, 'anthropic', 'gemini', 'openai-compatible'];

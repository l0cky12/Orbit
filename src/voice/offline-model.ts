import { isCloudModel, localOllama, readLocalModel } from '../local-model.js';
import { OpenAICompatibleProvider } from '../openai-compat.js';
import type { ApiKey, Provider } from '../provider.js';
import { ModelName } from '../selection.js';
import { OfflineRouteRefused } from './call-mode.js';

export function offlineOllama({ baseURL, model, effort }: { baseURL: string; model?: string | undefined; effort?: string | undefined }, key: ApiKey | undefined): Provider {
  const url = localOllama(baseURL);
  if (!model || !ModelName.safeParse(model).success) throw new OfflineRouteRefused('Choose an installed Ollama chat model for this call.');
  const name = model.replace(/:local$/i, '');
  if (isCloudModel(name)) throw new OfflineRouteRefused('This Ollama model runs in the cloud. Choose an installed local chat model.');

  // Ollama checks the source on the chat request itself, even if the model changes after /api/show.
  const provider = new OpenAICompatibleProvider({ kind: 'ollama', baseURL: url.href, model: `${name}:local`, effort, direct: true }, key);
  return {
    async complete(request, signal, listener) {
      await readLocalModel({ baseURL, key }, name, signal);
      return provider.complete({ ...request, tools: [], allowTools: false }, signal, listener);
    },
  };
}

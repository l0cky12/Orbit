import { z } from 'zod';
import { errorMessage } from '../logger.js';
import { OpenAICompatibleProvider } from '../openai-compat.js';
import { parseJson, postJson, type ApiKey, type Provider } from '../provider.js';
import { ModelName } from '../selection.js';
import { OfflineRouteRefused } from './call-mode.js';
import { loopbackUrl } from './local-api.js';

const MODEL_INFO_MS = 5_000;
const MAX_MODEL_INFO_BYTES = 1_000_000;
const ModelInfo = z.object({
  capabilities: z.array(z.string()),
  remote_host: z.string().optional(),
  remote_model: z.string().optional(),
});

export function offlineOllama({ baseURL, model, effort }: { baseURL: string; model?: string | undefined; effort?: string | undefined }, key: ApiKey | undefined): Provider {
  const url = loopbackUrl(baseURL);
  if (url.pathname !== '/v1') throw new OfflineRouteRefused('Set the offline Ollama base URL to the server address ending in /v1.');
  if (!model || !ModelName.safeParse(model).success) throw new OfflineRouteRefused('Choose an installed Ollama chat model for this call.');
  const name = model.replace(/:local$/i, '');
  if (/[:-]cloud(?=[:/]|$)/i.test(name)) throw new OfflineRouteRefused('This Ollama model runs in the cloud. Choose an installed local chat model.');

  // Ollama checks the source on the chat request itself, even if the model changes after /api/show.
  const provider = new OpenAICompatibleProvider({ kind: 'ollama', baseURL: url.href, model: `${name}:local`, effort, direct: true }, key);
  return {
    async complete(request, signal, listener) {
      const deadline = AbortSignal.timeout(MODEL_INFO_MS);
      const { bytes } = await postJson({
        url: `${url.origin}/api/show`,
        body: { model: name },
        key,
        authorize: (value) => ({ authorization: `Bearer ${value}` }),
        signal: AbortSignal.any([signal, deadline]),
        direct: true,
      }, MAX_MODEL_INFO_BYTES).catch((error: unknown) => {
        signal.throwIfAborted();
        if (error instanceof OfflineRouteRefused) throw error;
        const reason = deadline.aborted ? 'Ollama did not answer in time' : errorMessage(error);
        throw new Error(`Could not verify the local Ollama model. Start Ollama and check that the selected model is installed. ${reason}`);
      });
      const info = ModelInfo.safeParse(parseJson(bytes.toString('utf8'))).data;
      if (info?.remote_host || info?.remote_model) throw new OfflineRouteRefused('This Ollama model runs in the cloud. Choose an installed local chat model.');
      if (!info?.capabilities.includes('completion')) throw new OfflineRouteRefused('Ollama could not confirm that this is an installed chat model. Check the model and update Ollama.');
      return provider.complete({ ...request, tools: [], allowTools: false }, signal, listener);
    },
  };
}

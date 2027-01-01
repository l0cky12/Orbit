// Asks every service in src/hosted-providers.ts with a made-up key. Usage: npm run build && node scripts/hosted-providers/check.mjs [kind ...]
// It passes when the service refuses the key the way the table says, so a wrong address or a retired service fails here.
import { ApiModels } from '../../dist/api-models.js';
import { HOSTED } from '../../dist/hosted-providers.js';
import { OpenAICompatibleProvider } from '../../dist/openai-compat.js';
import { AccessRefused } from '../../dist/provider.js';

const key = { name: 'TEST_KEY', value: 'invalid-key-0123456789abcdef', source: 'environment' };
const wanted = process.argv.slice(2);
const request = { system: 'Answer.', tools: [], allowTools: false, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

const checks = Object.entries(HOSTED).filter(([kind]) => wanted.length === 0 || wanted.includes(kind)).map(async ([kind, { baseURL, hidesBadKeys }]) => {
  const { models, modelsProblem } = await new ApiModels().list({ kind, baseURL }, key);
  const model = models[0]?.id ?? 'any-model';
  const answer = await new OpenAICompatibleProvider({ kind, model, baseURL }, key).complete(request, AbortSignal.timeout(20_000)).catch((error) => error);
  const isRefused = answer instanceof AccessRefused || /40[13]|model not found/i.test(answer.message);
  const listPassed = hidesBadKeys ? models.length > 0 : modelsProblem !== null && !/HTTP 404|HTTP 5|reach|in time|malformed/.test(modelsProblem);
  return { kind, passed: listPassed && (isRefused || hidesBadKeys === true), list: modelsProblem ?? `${models.length} models`, chat: answer.message ?? 'answered' };
});
const results = await Promise.all(checks);
for (const { kind, passed, list, chat } of results) console.log(`${passed ? 'pass' : 'FAIL'}  ${kind}: list: ${list.slice(0, 90)} | chat: ${chat.slice(0, 90)}`);
process.exitCode = results.every(({ passed }) => passed) ? 0 : 1;

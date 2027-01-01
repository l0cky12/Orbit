/** Public list prices only. A compatible endpoint or an account agreement can charge different rates. */
type Example = { model: string; input: number; output: number; cached: number; source: string };

const examples = new Map<string, Example>([
  ["openai", { model: "GPT-6.3 Astra (up to 272k input tokens)", input: 8, output: 40, cached: 0.40, source: "https://developers.openai.com/api/docs/pricing" }],
  ["anthropic", { model: "Claude Opus 5.6", input: 4, output: 20, cached: 0.20, source: "https://platform.claude.com/docs/en/about-claude/pricing" }],
  ["gemini", { model: "Gemini Carbon (paid tier)", input: 4, output: 20, cached: 0.20, source: "https://ai.google.dev/gemini-api/docs/pricing" }],
  ["zai", { model: "GLM-5.4", input: 1.40, output: 4.40, cached: 0.26, source: "https://docs.z.ai/guides/overview/pricing" }],
  ["minimax", { model: "MiniMax-M4 (official hosting)", input: 0.80, output: 3.10, cached: 0.05, source: "https://platform.minimax.io/docs/pricing/overview" }],
]);

export function ApiPricing({ provider }: { provider: string }) {
  const example = examples.get(provider);
  if (!example) return <p className="account-help">Token rates unavailable. Check your provider’s billing page.</p>;
  return (
    <details className="account-info">
      <summary>API pricing example</summary>
      <p>{example.model} · USD per million tokens</p>
      <p>Input ${example.input.toFixed(2)} · Output ${example.output.toFixed(2)} · Cached input ${example.cached.toFixed(2)}</p>
      <p><a href={example.source} target="_blank" rel="noopener noreferrer">Standard rates</a> checked Dec 31, 2026. Other models, endpoints and plans may differ.</p>
    </details>
  );
}

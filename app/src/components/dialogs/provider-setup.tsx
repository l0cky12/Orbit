import { useState, type FormEvent } from "react";
import type { LoginMethod } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { aimAt, opensSignIn, providers } from "../../ui/models";
import { textIn } from "./form";

export interface AccountMethod {
  readonly provider: string;
  readonly name: string;
  readonly method?: LoginMethod;
  readonly opensBrowser?: boolean;
  readonly api?: boolean;
}

const plans: Partial<Record<string, [string, string]>> = {
  openai: ["ChatGPT Plus · $20/month", "https://chatgpt.com/pricing/"],
  anthropic: ["Claude Pro · $20/month", "https://claude.com/pricing"],
  "github-copilot": ["Copilot Pro · $10/user/month", "https://github.com/features/copilot/plans"],
};
const prices: Partial<Record<string, string>> = {
  openai: "https://openai.com/api/pricing/",
  gemini: "https://ai.google.dev/gemini-api/docs/pricing",
  openrouter: "https://openrouter.ai/models",
};

export function Pricing({ brand }: { brand: string }) {
  const plan = plans[brand];
  const api = prices[brand];
  if (!api && !plan) return null;
  return (
    <p className="provider-pricing">
      {plan && <a href={plan[1]} target="_blank" rel="noreferrer noopener">{plan[0]} (US list price)</a>}
      {api && <a href={api} target="_blank" rel="noreferrer noopener">API usage rates</a>}
    </p>
  );
}

const idOf = ({ provider, method }: AccountMethod) => `${provider}:${method ?? "key"}`;

export function AddAccount({ methods, done }: { methods: readonly AccountMethod[]; done: () => void }) {
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = methods.find((item) => idOf(item) === choice) ?? methods[0];
  if (!selected) return null;
  const { provider, method, name, api, opensBrowser } = selected;
  const custom = provider === "openai-compatible";
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const label = textIn(data, "label").trim();
    const value = textIn(data, "key").trim();
    const endpoint = textIn(data, "endpoint").trim();
    if (!label || (!method && !custom && !value) || (custom && !endpoint)) return;
    const password = event.currentTarget.querySelector<HTMLInputElement>('[name="key"]');
    if (password) password.value = "";
    setBusy(true);
    setError("");
    aimAt(provider);
    if (opensBrowser) opensSignIn(provider);
    try {
      await providers.account(provider, {
        action: "add", label, ...(method && { method }), ...(value && { value }),
        ...(custom && { endpoint }), ...(api && { verify: true }),
      });
      done();
    } catch (failure) {
      setError(troubleOf(failure));
      password?.focus();
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="setting-card account-form provider-setup" aria-label="Add account" onSubmit={submit}>
      <h3>Add account</h3>
      <label>Account name<input name="label" placeholder="Work" required maxLength={60} autoComplete="off" pattern=".*\S.*" disabled={busy} /></label>
      <label>Authentication method
        <select value={idOf(selected)} onChange={(event) => { setChoice(event.target.value); setError(""); }} disabled={busy}>
          {methods.map((item) => <option key={idOf(item)} value={idOf(item)}>{item.name}</option>)}
        </select>
      </label>
      {custom && <>
        <label>Server address<input type="url" name="endpoint" placeholder="http://localhost:1234/v1" autoComplete="off" spellCheck={false} required disabled={busy} /></label>
        <small>Use HTTPS or a local server like LM Studio. Only send keys to a trusted server.</small>
      </>}
      {!method && <label>{custom ? "API key (optional)" : name}
        <input key={provider} name="key" type="password" autoComplete="off" spellCheck={false} required={!custom} readOnly={busy} />
      </label>}
      {api && <small>Skydocked checks the model list. Some providers verify keys on the first message.</small>}
      {error && <p role="alert" className="provider-problem">{error}</p>}
      <div className="account-actions">
        <button type="button" className="pill is-quiet" disabled={busy} onClick={done}>Cancel</button>
        <button className="pill is-solid" type="submit" disabled={busy}>{busy ? "Connecting…" : method ? "Sign in" : api ? "Verify and save" : "Save key"}</button>
      </div>
    </form>
  );
}

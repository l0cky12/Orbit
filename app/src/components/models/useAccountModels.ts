import { useEffect, useState } from "react";
import { accountsOf, listedBy, modelsOf } from "../../core/providers/catalog";
import type { ListedModel, Overview, Selection } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { providers } from "../../ui/models";
import { mode } from "../../ui/session";

type Target = Pick<Selection, "provider" | "account">;
type Result = { provider: string; id: string; models: readonly ListedModel[]; error?: string };

/** Browsing an API account is temporary until a model is picked. Never replace the default catalog. */
export function useAccountModels(overview: Overview | null, choice: Target | undefined, enabled = true) {
  const [browse, setBrowse] = useState<Target>();
  const [result, setResult] = useState<Result>();
  const target = browse ?? choice;
  const apis = enabled && mode.kind === "local" ? overview?.api ?? [] : [];
  const api = apis.find(({ provider }) => provider === target?.provider);
  const provider = api?.provider;
  const account = overview && provider && target?.account ? accountsOf(overview, provider).find(({ id }) => id === target.account) : undefined;
  const id = account && !account.isDefault ? account.id : undefined;
  useEffect(() => {
    if (!provider || !id) return;
    let active = true;
    void providers.accountModels(provider, id).then(
      (models) => { if (active) setResult({ provider, id, models }); },
      (error: unknown) => { if (active) setResult({ provider, id, models: [], error: troubleOf(error) }); },
    );
    return () => { active = false; };
  }, [provider, id, browse]);
  const answer = provider && id && result?.provider === provider && result.id === id ? result : undefined;
  const defaults = overview ? modelsOf(overview) : [];
  const missing = api && target?.account && !account;
  const models = api && (id || missing || browse) ? [
    ...(id || missing ? listedBy({ ...api, models: missing ? [] : answer?.models ?? [] }) : defaults.filter((model) => model.provider === provider)),
    ...defaults.filter((model) => model.provider !== provider),
  ] : defaults;
  const select = (next?: Target) => {
    if (!next && !browse) return;
    setResult(undefined);
    setBrowse(next);
  };
  const status = missing ? "Account unavailable. Choose another account."
    : !id ? undefined
    : !answer ? "Loading account models…"
    : answer.error ?? (answer.models.length ? undefined : "This account has no models.");
  return {
    models, select, status,
    retry: answer?.error ? () => select({ provider: answer.provider, account: answer.id }) : undefined,
    accountFor: (key: string) => key === target?.provider ? target.account : undefined,
    apis: apis.filter(({ provider }) => overview && (accountsOf(overview, provider).length > 0 || (provider === choice?.provider && choice.account))),
  };
}

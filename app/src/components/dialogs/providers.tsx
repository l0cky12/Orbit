import { useEffect, useState } from "react";
import { brandOf, EFFORT_NAMES, matchesProvider, modelsOf, type Model } from "../../core/providers/catalog";
import { isWaiting } from "../../core/providers/store";
import type { ApiProvider, Overview } from "../../core/providers/types";
import { providers, useProviders } from "../../ui/models";
import { mode } from "../../ui/session";
import { Icon } from "../Icon";
import { AccountDirectory } from "./provider-accounts";
import { CliRow } from "./provider-cli";
import { keyBrands, ModelKeyForm, SetupSteps, type KeyBrand } from "./provider-keys";
import { ProviderRow } from "./provider-row";

const POLL_MS = 1000;

function KeyRow({ brand, overview }: { brand: KeyBrand; overview: Overview }) {
  const [open, setOpen] = useState(false);
  const { id, name } = brand;
  const { configured } = overview;
  const api = overview.api?.find(({ provider }) => provider === id);
  const key = api?.key;
  const models = modelsOf(overview).filter(({ provider }) => provider === id);
  const used = configured.provider === id;
  const usedModel = [configured.model && models.find(({ isConfigured }) => isConfigured)?.name, configured.effort && EFFORT_NAMES[configured.effort]].filter(Boolean).join(" · ");
  const isReady = used || key?.configured || (api && !key && models.length > 0);
  const status = used ? "Default" : key ? (key.configured ? "Key set" : "No key") : isReady ? "Running" : "Not in use";
  const note = (
    <>
      <small>{(used && usedModel) || (id === "ollama" ? "Runs on your computer" : "API key")}</small>
      {api?.modelsProblem && <small className="provider-problem">{api.modelsProblem}</small>}
    </>
  );
  const action = (
    <button className="pill is-quiet" aria-expanded={open} aria-controls={`setup-${id}`} aria-label={`Set up ${name}`} onClick={() => setOpen(!open)}>
      Set up
    </button>
  );
  return (
    <ProviderRow provider={id} name={name} note={note} tone={isReady && !api?.modelsProblem ? "good" : "quiet"} status={status} action={action} models={models}>
      {open && (key ? <ModelKeyForm brand={brand} status={key} problem={api.problem} /> : <SetupSteps brand={brand} api={api} />)}
    </ProviderRow>
  );
}

/** A server of the user's own, which only config.json sets up. */
function ServerRow({ api: { provider, problem, modelsProblem }, models }: { api: ApiProvider; models: readonly Model[] }) {
  const trouble = problem ?? modelsProblem;
  const note = (
    <>
      <small>{provider}</small>
      {trouble && <small className="provider-problem">{trouble}</small>}
    </>
  );
  return <ProviderRow provider={provider} name="Your own server" note={note} tone={trouble ? "bad" : "good"} status={trouble ? "Not usable" : "Set up"} models={models} />;
}

/** Asks agentd about the providers, and about an install or a sign-in that waits, for as long as the caller is shown. */
export function useLiveProviders() {
  const state = useProviders();
  const { overview } = state;
  const polling = isWaiting(overview);
  useEffect(() => void providers.load(), []);
  useEffect(() => {
    if (!polling) return;
    let timer = 0;
    let open = true;
    const wait = () => {
      timer = window.setTimeout(() => void providers.poll().then(() => open && wait()), POLL_MS);
    };
    wait();
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [polling]);
  return state;
}

/** Explanation for older managed Homes and for onboarding when only API keys are available. */
export const HOME_KEYS = "In Skydocked Home, API keys you enter here are stored on your Skydocked Cloud box. Keys on a local Skydocked stay on that computer and never transfer when you move.";
const HOME_CLI = "A Skydocked Cloud box does not support CLI sign-in or install. Use an API key.";

export function Providers({ find }: { find?: string | undefined }) {
  const { overview, checking, trouble } = useLiveProviders();
  const [query, setQuery] = useState("");
  const inHome = mode.kind === "home";
  if (!overview) {
    return (
      <div className="providers" aria-busy={checking}>
        <h2>Providers</h2>
        {trouble && <p className="providers-trouble" role="alert">{trouble}</p>}
        <button className="link-button" data-action="check-providers" disabled={checking} onClick={() => void providers.load()}>
          {checking ? "Checking" : "Check again"}
        </button>
      </div>
    );
  }
  if (overview.accounts) {
    return (
      <div className="providers" aria-busy={checking}>
        {trouble && <p className="providers-trouble" role="alert">{trouble}</p>}
        <AccountDirectory first={find} overview={overview} home={inHome} checking={checking} />
        {inHome && overview.privateHomeCli !== false && <p className="providers-home" role="note">{overview.privateHomeCli
          ? "Providers run on your Home server. Anyone signed in to this Home can use and manage these accounts."
          : <>{HOME_KEYS} {HOME_CLI}</>}</p>}
      </div>
    );
  }
  const models = modelsOf(overview);
  // Older daemons support one key or sign-in per runtime, with no account endpoints.
  const matches = (id: string, name = id) => matchesProvider(brandOf(id, overview) ?? { id, name }, [id, name], query);
  const servers = overview.api?.filter(({ provider, name }) => !brandOf(provider) && matches(provider, name)) ?? [];
  const keys = keyBrands.filter(({ id }) => (!inHome || id !== "ollama") && matches(id));
  const programs = inHome ? [] : overview.cli.filter(({ provider, name }) => matches(provider, name));
  return (
    <div className="providers account-directory" aria-busy={checking}>
      <h2>Providers</h2>
      {trouble && <p className="providers-trouble" role="alert">{trouble}</p>}
      {inHome && <p className="providers-home" role="note">{HOME_KEYS} {HOME_CLI}</p>}
      <label className="library-search">
        <Icon name="search" size={14} />
        <input type="search" aria-label="Search providers" placeholder="Search providers" value={query} onChange={({ target }) => setQuery(target.value)} />
      </label>
      <ul className="setting-card">
        {programs.map((cli) => <CliRow cli={cli} models={models.filter(({ provider }) => provider === cli.provider)} key={cli.provider} />)}
        {keys.map((brand) => <KeyRow brand={brand} overview={overview} key={brand.id} />)}
        {servers.map((api) => <ServerRow api={api} models={models.filter(({ provider }) => provider === api.provider)} key={api.provider} />)}
        {!programs.length && !keys.length && !servers.length && <li className="account-empty" role="status">No matching providers</li>}
      </ul>
      <p className="account-help">Update agentd to manage multiple accounts for each provider.</p>
      <button className="link-button account-refresh" data-action="check-providers" disabled={checking} onClick={() => void providers.load()}>
        {checking ? "Checking" : "Check again"}
      </button>
    </div>
  );
}

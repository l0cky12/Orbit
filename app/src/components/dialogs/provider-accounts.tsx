import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { brandOf, brands, EFFORT_NAMES, isConnected, isUsable, modelsOf } from "../../core/providers/catalog";
import type { AccountAction, ApiProvider, CliStatus, LoginMethod, Overview, ProviderAccount } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { aimAt, opensSignIn, providers } from "../../ui/models";
import { Icon } from "../Icon";
import { BrandLogo } from "../models/BrandLogo";
import { textIn } from "./form";
import { chipOf, CliAction, CliNote, InstallState, LoginState, OtherMethod } from "./provider-cli";
import { KeyForm, sourceOf } from "./provider-keys";
import { Chip, ProviderModels, type Tone } from "./provider-row";
import "./provider-accounts.css";

type Entry = {
  provider: string;
  name: string;
  accounts: readonly ProviderAccount[];
  cli?: CliStatus;
  api?: ApiProvider;
};

/** The sign-in or key that the computer has itself. */
const PRIMARY = "primary";

function statusOf({ cli, api, accounts }: Entry): [Tone, string] {
  if (accounts.some(({ login }) => login?.state === "pending")) return ["wait", "Signing in"];
  if (cli) return chipOf(cli);
  if (api?.key && !api.key.configured) return ["quiet", "No key"];
  if (api?.problem || api?.modelsProblem) return ["bad", "Check setup"];
  if (api?.key) return ["good", "Key set"];
  return api?.models.length ? ["good", "Running"] : ["quiet", "Set up"];
}

function accountStatus(entry: Entry, account: ProviderAccount): [Tone, string] {
  const login = account.id === PRIMARY ? entry.cli?.login : account.login;
  if (login?.state === "pending") return ["wait", "Signing in"];
  if (login && login.state !== "completed") return ["bad", "Check sign-in"];
  if (account.isDefault) return entry.cli ? chipOf(entry.cli) : statusOf(entry);
  if (login?.state === "completed") return ["good", "Signed in"];
  if (account.key?.configured || (entry.api && account.id !== PRIMARY)) return ["good", "Key saved"];
  return ["quiet", account.key ? "No key" : "Not checked"];
}

const countOf = ({ accounts }: Entry) => accounts.filter(({ isNew }) => !isNew).length;

const accountCount = (count: number) => count === 1 ? "1 account" : `${count} accounts`;

function Summary({ entry, open }: { entry: Entry; open: () => void }) {
  const { provider, name, api } = entry;
  const [tone, status] = statusOf(entry);
  const count = countOf(entry);
  const summary = (count ? tone === "bad" : api && !api.key) ? status : accountCount(count);
  return (
    <li className="provider" data-provider={provider}>
      <button className="account-summary" onClick={open} title={status} aria-description={status}>
        <BrandLogo provider={provider} />
        <b>{name}</b>
        <small>{summary}</small>
        <Icon name="chevronRight" size={14} />
      </button>
    </li>
  );
}

/** What stays when Skydocked stops using something that belongs to the computer. */
function keptOf({ cli, name }: Entry, { id, key }: ProviderAccount) {
  if (id !== PRIMARY) return null;
  if (cli) return ` You stay signed in to ${name} outside Skydocked.`;
  return key?.source === "environment" ? ` ${key.name} stays in the environment of agentd.` : null;
}

type Edit = "add" | "rename" | "replace" | "remove";

function AccountForm({ entry, account, edit, busy, onSubmit, cancel }: {
  entry: Entry;
  account: ProviderAccount | undefined;
  edit: Edit;
  busy: boolean;
  onSubmit: (action: AccountAction) => void;
  cancel: () => void;
}) {
  const methods = entry.cli?.methods;
  const name = edit === "rename" || edit === "add";
  const key = edit === "replace" || (edit === "add" && !methods);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const label = textIn(form, "label").trim();
    const value = textIn(form, "key").trim();
    if ((name && !label) || (key && !value)) return;
    const password = event.currentTarget.querySelector<HTMLInputElement>('[name="key"]');
    if (password) password.value = "";
    if (edit === "add") {
      const method = textIn(form, "method") as LoginMethod || methods?.[0];
      onSubmit({ action: "add", label, ...(method ? { method } : { value }) });
    } else if (account) {
      const { id } = account;
      if (edit === "rename") onSubmit({ action: edit, id, label });
      if (edit === "replace") onSubmit({ action: edit, id, value });
      if (edit === "remove") onSubmit({ action: edit, id });
    }
  };
  const confirm = { add: methods ? "Sign in" : "Save key", remove: "Remove", replace: "Replace key", rename: "Save name" }[edit];
  return (
    <form className="account-form" onSubmit={submit}>
      {edit === "remove" && <p>Remove <strong>{account?.label}</strong>? Bots using this account will need another one.{account && keptOf(entry, account)}</p>}
      {name && <input name="label" aria-label="Account name" placeholder="Account name" defaultValue={edit === "rename" ? account?.label : ""} maxLength={60} autoComplete="off" autoFocus required pattern=".*\S.*" />}
      {key && <input type="password" name="key" aria-label={`${entry.name} API key`} placeholder="Paste API key" autoComplete="off" spellCheck={false} required autoFocus={!name} />}
      {edit === "add" && methods && methods.length > 1 && (
        <select name="method" aria-label="Sign-in method">
          {methods.map((method) => <option key={method} value={method}>{method === "device" ? "Device code" : "Browser"}</option>)}
        </select>
      )}
      <div className="account-actions">
        <button type="button" className="pill is-quiet" onClick={cancel} disabled={busy}>Cancel</button>
        <button type="submit" className="pill is-solid" disabled={busy}>{busy ? "Saving…" : confirm}</button>
      </div>
    </form>
  );
}

const KEYLESS = {
  ollama: "Start Ollama on the computer running agentd. Local models need no key.",
  server: "This server uses the connection in config.json.",
};

function AccountDetail({ entry, overview }: { entry: Entry; overview: Overview }) {
  const { provider, name, cli, api, accounts } = entry;
  const models = modelsOf(overview).filter((model) => model.provider === provider);
  const [tone, status] = statusOf(entry);
  const configured = models.find((model) => model.isConfigured);
  const waiting = accounts.find(({ login }) => login?.state === "pending");
  const hasPrimary = accounts.some(({ id }) => id === PRIMARY);
  const count = countOf(entry);
  const [selected, select] = useState<string | null>(waiting?.id ?? (hasPrimary && cli?.login?.state === "pending" ? PRIMARY : null));
  const [edit, setEdit] = useState<Edit | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = accounts.find((each) => each.isDefault);
  const chosen = accounts.find(({ id }) => id === selected);
  const expanded = useRef<HTMLLIElement>(null);
  const newDefault = useRef<HTMLButtonElement>(null);
  const focusDefault = useRef(false);
  useLayoutEffect(() => {
    expanded.current?.scrollIntoView({ block: "nearest" });
  }, [chosen?.id, edit, chosen?.login?.url, cli?.login?.url]);
  useLayoutEffect(() => {
    if (busy || !focusDefault.current) return;
    focusDefault.current = false;
    newDefault.current?.focus();
  }, [busy]);
  const isPrimary = chosen?.id === PRIMARY;
  const visible = accounts.filter(({ label }) => label.toLowerCase().includes(query.trim().toLowerCase()));
  const target = cli && chosen && !(overview.privateHomeCli && isPrimary) && (isPrimary ? { ...cli, signedIn: chosen.isDefault ? cli.signedIn : null } : {
    ...cli, account: chosen.id, login: chosen.login,
    signedIn: chosen.isDefault ? cli.signedIn : chosen.login?.state === "completed",
  });
  const show = (id: string | null, form: Edit | null = null) => {
    if (form === "add") setQuery("");
    select(id);
    setEdit(form);
    setError("");
  };
  const change = async (action: AccountAction) => {
    setError("");
    setBusy(true);
    if (action.action === "add") {
      aimAt(provider);
      if (cli && action.method === cli.methods[0]) opensSignIn(cli.provider);
    }
    try {
      const id = await providers.account(provider, action);
      focusDefault.current = action.action === "default";
      setQuery("");
      show(action.action === "remove" || action.action === "default" || action.action === "restore" ? null : id);
    } catch (failure) {
      setError(troubleOf(failure));
    } finally {
      setBusy(false);
    }
  };
  const canAdd = !cli || (isUsable(cli) && cli.methods.length > 0);
  const issue = api?.modelsProblem ?? (api?.key?.configured !== false && api?.problem);
  const showDefault = count > 1 && canAdd && tone !== "wait";
  const isSetAside = overview.setAside?.includes(provider);
  return (
    <div className="account-detail" data-provider={provider}>
      <div className="setting-card">
        <div className="account-heading">
          <BrandLogo provider={provider} />
          <div>
            <b>{name}</b>
            {!count && canAdd && tone !== "wait" && !(api && !api.key)
              ? <Chip tone="quiet">{accountCount(0)}</Chip>
              : (tone !== "good" || chosen?.isDefault) && <Chip tone={tone}>{showDefault ? `Default · ${status}` : status}</Chip>}
          </div>
          {canAdd && edit !== "add" && (
            <button className="pill is-solid" disabled={busy} onClick={() => show(null, "add")}>{count > 0 && <Icon name="plus" size={14} />}{count ? "Add account" : cli ? "Sign in" : "Add API key"}</button>
          )}
          {cli && !canAdd && <CliAction cli={cli} />}
        </div>
        {issue && <p className="provider-problem">{issue}</p>}
        {cli && overview.privateHomeCli && (
          <p>Remove an added account to delete its sign-in from the server. Removing the server’s own account only disconnects it from Skydocked.</p>
        )}
        {cli && <InstallState cli={cli} />}
        {edit === "add" && <AccountForm entry={entry} account={undefined} edit={edit} busy={busy} onSubmit={change} cancel={() => show(null)} />}
        {cli && !hasPrimary && cli.login && <><LoginState cli={cli} />{cli.login.state === "pending" && <div className="account-new"><CliAction cli={cli} /></div>}</>}
        {accounts.length > 5 && (
          <label className="library-search">
            <Icon name="search" size={14} />
            <input type="search" aria-label="Find an account" placeholder="Find an account" value={query} onChange={(event) => { setQuery(event.target.value); show(null); }} />
          </label>
        )}
        {accounts.length > 0 && <ul className="account-list scrolls" aria-label={`${name} accounts`}>
          {visible.map((account) => {
            const { label, id, isDefault, isNew } = account;
            const login = id === PRIMARY ? cli?.login : account.login;
            const open = chosen === account;
            const [accountTone, state] = accountStatus(entry, account);
            return (
              <li key={id} data-account={id} ref={open ? expanded : undefined}>
                <div className="account-line">
                  <button className="account-name" ref={isDefault ? newDefault : undefined} aria-description={state} aria-expanded={open} disabled={busy} onClick={() => show(open ? null : id)}>
                    <i className="account-dot" title={state} data-tone={accountTone} />
                    <span title={label}>{label}</span>
                    <Icon name={open ? "chevronDown" : "chevronRight"} size={13} />
                  </button>
                  {login?.state === "pending" && <small>Signing in</small>}
                  {!open && login && !["pending", "completed"].includes(login.state) && <small>Check sign-in</small>}
                  {count < 2 || isNew ? null : isDefault ? <span className="account-default">Default</span> : (
                    <button className="pill set-default" aria-label={`Set ${label} as default`} disabled={busy} onClick={() => void change({ action: "default", id })}>Set default</button>
                  )}
                </div>
                {open && (
                  <div className="account-options">
                    {edit ? (
                      <AccountForm entry={entry} account={chosen} edit={edit} busy={busy} onSubmit={change} cancel={() => show(id)} />
                    ) : (
                      <>
                        {isPrimary && account.key && (account.key.configured && account.key.source !== "environment"
                          ? <KeyForm brand={{ id: provider, name }} status={account.key} problem={null} hint="" onSave={(value) => providers.saveKey(provider, value)} />
                          : account.key.configured && <p>{sourceOf(account.key)}</p>)}
                        {isPrimary && api && !api.key && !account.key && <p>{KEYLESS[provider === "ollama" ? "ollama" : "server"]}</p>}
                        <div className="account-actions">
                          {!isDefault && accountTone === "good" && <span role="status" className="account-connected">{state}</span>}
                          {target && canAdd && <CliAction cli={target} />}
                          {!isPrimary && api && <button className="pill is-quiet" onClick={() => show(id, "replace")}>Replace key</button>}
                          <button className="link-button" onClick={() => show(id, "rename")}>Rename</button>
                          {login?.state !== "pending" && <button className="link-button remove-account" onClick={() => show(id, "remove")}>Remove</button>}
                        </div>
                        {target && <><OtherMethod cli={target} /><LoginState cli={target} /></>}
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
          {!visible.length && <li className="account-empty">No matching accounts</li>}
        </ul>}
        {api && !api.key && !count && <p className="account-help">{KEYLESS[provider === "ollama" ? "ollama" : "server"]}</p>}
      </div>
      {error && <p className="provider-problem" role="alert">{error}</p>}
      {isSetAside && (
        <p className="account-help">
          <button className="link-button" disabled={busy} onClick={() => void change({ action: "restore" })}>{cli ? `Use the ${name} sign-in of ${overview.privateHomeCli ? "the server" : "this computer"}` : "Use the key of this computer"}</button>
        </p>
      )}
      {count === 0 && canAdd && !isConnected(overview, provider) && <p className="account-help">The models of {name} show up in the model picker once you have an account.</p>}
      {count > 1 && (api?.key?.configured === false || (cli?.signedIn === false && !cli.worksSignedOut)) && (
        <p className="account-help">
          Connect {active?.label} or set a connected account as default to load its models.
        </p>
      )}
      {configured && <p className="account-help">Configured model · {configured.name}{overview.configured.effort && ` · ${EFFORT_NAMES[overview.configured.effort]}`}</p>}
      <ProviderModels provider={provider} name={name} models={models} />
      {cli && <details className="account-info" open={!isUsable(cli)}><summary>CLI details</summary><CliNote cli={cli} /></details>}
    </div>
  );
}

/** `first` is the provider whose page opens at once. */
export function AccountDirectory({ first = null, overview, home, checking }: { first?: string | null | undefined; overview: Overview; home: boolean; checking: boolean }) {
  const [opened, setOpened] = useState(first);
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<{ provider: string; scrollTop: number } | null>(null);
  const open = (provider: string) => {
    previous.current = { provider, scrollTop: root.current?.closest(".settings-page")?.scrollTop ?? 0 };
    setOpened(provider);
  };
  const profiles = (provider: string) => overview.accounts?.filter((each) => each.provider === provider) ?? [];
  const subscriptions = home && !overview.privateHomeCli ? [] : brands.flatMap((brand) => {
    const cli = overview.cli.find(({ provider }) => provider === brand.cli);
    return cli ? [{ name: cli.name, provider: cli.provider, cli, accounts: profiles(cli.provider) }] : [];
  });
  const apis = (overview.api ?? []).filter(({ provider, key, problem }) => !(home && provider === "ollama") && (brandOf(provider) || profiles(provider).length || key || !problem)).map((api) => ({
    name: brandOf(api.provider)?.name ?? "OpenAI-compatible server", provider: api.provider, api, accounts: profiles(api.provider),
  }));
  const entries = [...subscriptions, ...apis];
  const entry = entries.find(({ provider }) => provider === opened);
  useLayoutEffect(() => {
    const page = root.current?.closest(".settings-page");
    if (opened) {
      page?.scrollTo(0, 0);
      root.current?.querySelector<HTMLButtonElement>(".account-back")?.focus({ preventScroll: true });
    } else if (previous.current) {
      const { provider, scrollTop } = previous.current;
      page?.scrollTo(0, scrollTop);
      root.current?.querySelector<HTMLButtonElement>(`[data-provider="${CSS.escape(provider)}"] button`)?.focus({ preventScroll: true });
      previous.current = null;
    }
  }, [opened]);
  const group = (label: string, entries: Entry[]) => entries.length > 0 && (
    <section>
      <h3>{label}</h3>
      <ul className="setting-card">{entries.map((item) => <Summary key={item.provider} entry={item} open={() => open(item.provider)} />)}</ul>
    </section>
  );
  return (
    <div ref={root} className="account-directory">
      <div className="account-toolbar">
        <h2>Providers</h2>
        {entry ? (
          <button className="pill is-quiet account-back" onClick={() => setOpened(null)}><Icon name="chevronRight" size={14} />All providers</button>
        ) : <span>{accountCount(entries.reduce((sum, item) => sum + countOf(item), 0))}</span>}
      </div>
      {entry ? <AccountDetail entry={entry} overview={overview} key={entry.provider} /> : (
        <>
          {group("Subscriptions", subscriptions)}
          {group("API keys", apis.filter(({ provider }) => provider !== "ollama"))}
          {group("Local models", apis.filter(({ provider }) => provider === "ollama"))}
        </>
      )}
      <button className="link-button account-refresh" data-action="check-providers" disabled={checking} onClick={() => void providers.load()}><Icon name="refresh" size={13} />{checking ? "Checking" : "Check again"}</button>
    </div>
  );
}

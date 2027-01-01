import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { brandOf, brands, brandsIn, EFFORT_NAMES, isConnected, isUsable, modelsOf, type Brand } from "../../core/providers/catalog";
import type { AccountAction, ApiProvider, CliStatus, Overview, ProviderAccount } from "../../core/providers/types";
import { isSimulated, troubleOf } from "../../native/bridge";
import { aimAt, opensSignIn, providers } from "../../ui/models";
import { Icon } from "../Icon";
import { BrandLogo } from "../models/BrandLogo";
import { textIn } from "./form";
import { AgentControls, AgentForm } from "./provider-agent";
import { chipOf, CliAction, CliNote, cliNoteOf, InstallState, LoginState, OtherMethod, otherMethodText } from "./provider-cli";
import { KeyForm, sourceOf } from "./provider-keys";
import { Chip, ProviderModels, type Tone } from "./provider-row";
import { AddAccount, Pricing, type AccountMethod } from "./provider-setup";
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
  if (api?.provider === "openai-compatible" && !accounts.length && api.problem) return ["quiet", "Set up"];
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
  if (account.endpoint) return ["quiet", "Server saved"];
  if (account.key?.configured || (entry.api && account.id !== PRIMARY)) return ["good", "Key saved"];
  return ["quiet", account.key ? "No key" : "Not checked"];
}

const countOf = ({ accounts }: Entry) => accounts.filter(({ isNew }) => !isNew).length;

const accountCount = (count: number) => count === 1 ? "1 account" : `${count} accounts`;

const signsIn = ({ cli }: Entry) => Boolean(cli?.methods.length);
/** A key works with a provider that has an API, and with an agent that has no better way in. */
const takesKey = ({ cli, api }: Entry, siblings: readonly Entry[]) =>
  api ? api.key !== null : Boolean(cli?.agent?.keyName) && !(cli?.methods.length && siblings.some((each) => each.api));

interface Row {
  readonly brand: Brand;
  readonly entries: readonly Entry[];
}

function methodsOf({ entries }: Row): AccountMethod[] {
  const methods: AccountMethod[] = [];
  for (const entry of entries) {
    const { cli, provider, name } = entry;
    if (cli && !isUsable(cli)) continue;
    for (const method of cli?.methods ?? []) {
      methods.push({ provider, method, name: `${name} · ${method === "device" ? "Use a device code" : "Sign in with browser"}`, opensBrowser: method === cli?.methods[0] });
    }
    if (provider === "openai-compatible") methods.push({ provider, name: "Server with optional API key", api: true });
    else if (takesKey(entry, entries)) methods.push({ provider, name: cli?.agent?.keyName ?? `${name} API key`, api: Boolean(entry.api) });
  }
  return methods;
}

/** What a provider asks for before anybody has set it up. */
function waysIn(entries: readonly Entry[]) {
  // A program that is not installed may not say yet how it signs in.
  const hasSignIn = entries.some((entry) => signsIn(entry) || (entry.cli && !entry.cli.agent));
  const hasKey = entries.some((entry) => takesKey(entry, entries));
  if (hasSignIn) return hasKey ? "Sign in or API key" : "Sign in";
  return hasKey ? "API key" : "";
}

function summaryOf({ entries }: Row): string {
  const count = entries.reduce((sum, entry) => sum + countOf(entry), 0);
  const statuses = entries.map((entry) => [entry, statusOf(entry)] as const);
  const urgent = statuses.find(([entry, [tone]]) => tone === "wait" || (tone === "bad" && countOf(entry)));
  if (urgent) return urgent[1][1];
  if (count) return accountCount(count);
  return statuses.find(([, [tone]]) => tone === "good")?.[1][1] ?? waysIn(entries);
}

function Summary({ row, open }: { row: Row; open: () => void }) {
  const { brand } = row;
  return (
    <li className="provider" data-provider={brand.id}>
      <button className="account-summary" onClick={open}>
        <BrandLogo provider={brand.id} />
        <b>{brand.name}</b>
        <small>{summaryOf(row)}</small>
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

/** Only a key is typed in. A sign-in needs one click. */
type Edit = "add" | "rename" | "replace" | "remove";

function AccountForm({ entry, account, edit, busy, onSubmit, cancel }: {
  entry: Entry;
  account: ProviderAccount | undefined;
  edit: Edit;
  busy: boolean;
  onSubmit: (action: AccountAction) => void;
  cancel: () => void;
}) {
  const name = edit === "rename";
  const key = edit === "replace" || edit === "add";
  const keyName = entry.cli?.agent?.keyName ?? `${entry.name} API key`;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const label = textIn(form, "label").trim();
    const value = textIn(form, "key").trim();
    if ((name && !label) || (key && !value)) return;
    const password = event.currentTarget.querySelector<HTMLInputElement>('[name="key"]');
    if (password) password.value = "";
    if (edit === "add") onSubmit({ action: "add", value });
    else if (account) {
      const { id } = account;
      if (edit === "rename") onSubmit({ action: edit, id, label });
      if (edit === "replace") onSubmit({ action: edit, id, value });
      if (edit === "remove") onSubmit({ action: edit, id });
    }
  };
  const confirm = { add: "Save key", remove: "Remove", replace: "Replace key", rename: "Save name" }[edit];
  return (
    <form className="account-form" onSubmit={submit}>
      {edit === "remove" && <p>Remove <strong>{account?.label}</strong>? Bots using this account will need another one.{account && keptOf(entry, account)}</p>}
      {name && <input name="label" aria-label="Account name" placeholder="Account name" defaultValue={account?.label} maxLength={60} autoComplete="off" autoFocus required pattern=".*\S.*" />}
      {key && <input type="password" name="key" aria-label={keyName} placeholder={`Paste your ${keyName}`} autoComplete="off" spellCheck={false} required autoFocus={!name} />}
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

function AccountDetail({ entry, siblings, overview, home }: { home: boolean; entry: Entry; siblings: readonly Entry[]; overview: Overview }) {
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
  const [checked, setChecked] = useState<string | null>(null);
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
    setChecked(null);
  };
  const change = async (action: AccountAction) => {
    setError("");
    setBusy(true);
    setChecked(null);
    if (action.action === "add") {
      if (!overview.takesAgents) action = { ...action, label: `Account ${accounts.length + 1}` };
      aimAt(provider);
      if (cli && action.method === cli.methods[0]) opensSignIn(cli.provider);
    }
    try {
      const id = await providers.account(provider, action);
      if (action.action === "check") return setChecked(id);
      focusDefault.current = action.action === "default";
      setQuery("");
      show(action.action === "remove" || action.action === "default" || action.action === "restore" ? null : id);
    } catch (failure) {
      setError(troubleOf(failure));
    } finally {
      setBusy(false);
    }
  };
  const isInstalled = !cli || isUsable(cli);
  const hasSignIn = isInstalled && signsIn(entry);
  const custom = provider === "openai-compatible";
  const hasKey = !active?.endpoint && isInstalled && takesKey(entry, siblings);
  const canAdd = hasSignIn || hasKey;
  const [method, otherMethod] = cli?.methods ?? [];
  const note = cli ? cliNoteOf(cli) : custom && active?.endpoint ? active.endpoint : api?.key ? "Uses an API key, billed per use" : provider === "ollama" ? "Runs on your own computer" : "Set up in config.json";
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
            <small>{note}</small>
            {!count && canAdd && tone === "quiet" ? null : (tone !== "good" || chosen?.isDefault) && <Chip tone={tone}>{showDefault ? `Default · ${status}` : status}</Chip>}
          </div>
          {hasKey && edit !== "add" && (
            <button className={hasSignIn ? "pill is-quiet" : "pill is-solid"} disabled={busy} onClick={() => show(null, "add")}>{count > 0 && <Icon name="plus" size={14} />}Add API key</button>
          )}
          {hasSignIn && method && !waiting && (
            <button className="pill is-solid" disabled={busy} onClick={() => void change({ action: "add", method })}>{count > 0 && <Icon name="plus" size={14} />}{count ? "Add account" : "Sign in"}</button>
          )}
          {cli && !isInstalled && <CliAction cli={cli} install={signsIn(entry) ? "Install and sign in" : "Install"} />}
        </div>
        {issue && <p className="provider-problem">{issue}</p>}
        {cli && overview.privateHomeCli && (
          <p>Remove an added account to delete its sign-in from the server. Removing the server’s own account only disconnects it from Skydocked.</p>
        )}
        {cli && <InstallState cli={cli} />}
        {hasSignIn && otherMethod && !waiting && !chosen && edit === null && (
          <button className="link-button cli-device account-other" disabled={busy} onClick={() => void change({ action: "add", method: otherMethod })}>{otherMethodText(otherMethod)}</button>
        )}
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
                    <i className="account-dot" aria-hidden="true" title={state} data-tone={accountTone} />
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
                        {!isDefault && account.endpoint && <p>{account.endpoint}</p>}
                        {isPrimary && account.key && (account.key.configured && account.key.source !== "environment"
                          ? <KeyForm brand={{ id: provider, name }} status={account.key} problem={null} hint="" onSave={(value) => providers.saveKey(provider, value)} />
                          : account.key.configured && <p>{sourceOf(account.key)}</p>)}
                        {isPrimary && api && !api.key && !account.key && <p>{KEYLESS[provider === "ollama" ? "ollama" : "server"]}</p>}
                        <div className="account-actions">
                          {!isDefault && accountTone === "good" && <span role="status" className="account-connected">{state}</span>}
                          {api && !home && <button className="pill is-quiet" disabled={busy} onClick={() => void change({ action: "check", id })}>Test connection</button>}
                          {checked === id && <span role="status" className="account-connected">{isSimulated ? "Sample models only. Test in the desktop app." : "Model list received"}</span>}
                          {target && canAdd && <CliAction cli={target} />}
                          {!isPrimary && (api || (cli?.agent && !signsIn(entry))) && <button className="pill is-quiet" onClick={() => show(id, "replace")}>Replace key</button>}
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
      {count === 0 && siblings.length === 1 && canAdd && !isConnected(overview, provider) && <p className="account-help">The models of {name} show up in the model picker once you have an account.</p>}
      {count > 1 && (api?.key?.configured === false || (cli?.signedIn === false && !cli.worksSignedOut)) && (
        <p className="account-help">
          {api && !home ? "Choose another API account in the model picker to load its models." : <>Connect {active?.label} or set a connected account as default to load its models.</>}
        </p>
      )}
      {configured && <p className="account-help">Configured model · {configured.name}{overview.configured.effort && ` · ${EFFORT_NAMES[overview.configured.effort]}`}</p>}
      <ProviderModels provider={provider} name={name} models={models} />
      {cli && <details className="account-info" open={!isUsable(cli)}><summary>Program details</summary><CliNote cli={cli} /></details>}
      {cli?.agent?.configuration && <AgentControls provider={cli.provider} config={cli.agent.configuration} />}
      {cli?.agent?.isCustom && <RemoveAgent cli={cli} />}
    </div>
  );
}

function RemoveAgent({ cli: { provider, name } }: { cli: CliStatus }) {
  const [asked, setAsked] = useState(false);
  const [trouble, setTrouble] = useState("");
  const remove = () => providers.removeAgent(provider).catch((error: unknown) => setTrouble(troubleOf(error)));
  return (
    <div className="account-help">
      {asked ? (
        <>
          <p>Remove <strong>{name}</strong> and its accounts from Skydocked? Bots using it will need another model.</p>
          <div className="account-actions">
            <button className="pill is-quiet" onClick={() => setAsked(false)}>Cancel</button>
            <button className="pill is-solid" onClick={() => void remove()}>Remove agent</button>
          </div>
        </>
      ) : <button className="link-button remove-account" onClick={() => setAsked(true)}>Remove this agent</button>}
      {trouble && <p className="provider-problem" role="alert">{trouble}</p>}
    </div>
  );
}

const OWN_AGENT = "own-agent";

/** `first` is the provider whose page opens at once. */
export function AccountDirectory({ first, overview, home, checking }: { first?: string | undefined; overview: Overview; home: boolean; checking: boolean }) {
  const [opened, setOpened] = useState(first ?? null);
  const [query, setQuery] = useState("");
  const [showsAll, setShowsAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<{ id: string; scrollTop: number } | null>(null);
  const open = (id: string) => {
    previous.current = { id, scrollTop: root.current?.closest(".settings-page")?.scrollTop ?? 0 };
    if (!home && id === "openai-compatible" && !profiles(id).length && !overview.api?.find((item) => item.provider === id)?.key) setAdding(true);
    setOpened(id);
  };
  const profiles = (provider: string) => overview.accounts?.filter((each) => each.provider === provider) ?? [];
  const clis = home && !overview.privateHomeCli ? [] : overview.cli.map((cli): Entry => ({ name: cli.name, provider: cli.provider, cli, accounts: profiles(cli.provider) }));
  const apis = (overview.api ?? []).filter(({ provider, key, problem }) => !(home && provider === "ollama") && ((!home && provider === "openai-compatible") || brands.some(({ id }) => id === provider) || profiles(provider).length || key || !problem)).map((api): Entry => ({
    name: api.name ?? brandOf(api.provider)?.name ?? "OpenAI-compatible server", provider: api.provider, api, accounts: profiles(api.provider),
  }));
  const entries = [...clis, ...apis];
  const rows = brandsIn(overview, entries.map(({ provider }) => provider)).map((brand): Row => ({ brand, entries: entries.filter(({ provider }) => brandOf(provider, overview)?.id === brand.id) }));
  const row = rows.find(({ brand }) => brand.id === (opened && brandOf(opened, overview)?.id));
  const wanted = query.trim().toLowerCase();
  const matches = ({ brand, entries }: Row) => {
    const aliases = brands.find(({ id }) => id === brand.id)?.aliases ?? "";
    const server = brand.id === "openai-compatible" ? "custom LM Studio" : "";
    return [brand.name, aliases, server, ...entries.flatMap(({ name, provider }) => [name, provider])].join(" ").toLowerCase().includes(wanted);
  };
  const isMajor = ({ brand, entries }: Row) => brands.some(({ id }) => id === brand.id) || entries.some((entry) => countOf(entry) || statusOf(entry)[0] === "wait" || entry.cli?.agent?.isCustom);
  const listed = rows.filter(wanted ? matches : showsAll || adding ? () => true : isMajor);
  const methods = row && !home ? methodsOf(row) : [];
  const setup = adding && methods.length > 0;
  const page = row ? "row" : opened === OWN_AGENT ? OWN_AGENT : null;
  useLayoutEffect(() => {
    const settings = root.current?.closest(".settings-page");
    if (page) {
      settings?.scrollTo(0, 0);
      root.current?.querySelector<HTMLElement>(setup ? ".provider-setup [name=label]" : ".account-back")?.focus({ preventScroll: true });
    } else if (previous.current) {
      const { id, scrollTop } = previous.current;
      settings?.scrollTo(0, scrollTop);
      root.current?.querySelector<HTMLButtonElement>(`[data-provider="${CSS.escape(id)}"] button`)?.focus({ preventScroll: true });
      previous.current = null;
    }
  }, [page, opened, setup]);
  return (
    <div ref={root} className="account-directory">
      <div className="account-toolbar">
        <h2>{row ? row.brand.name : page ? "Add your own agent" : adding ? "Add provider" : "Providers"}</h2>
        {page ? (
          <button className="pill is-quiet account-back" onClick={() => { setOpened(null); setAdding(false); }}><Icon name="chevronRight" size={14} />All providers</button>
        ) : !home ? (
          <div className="account-actions">
            {!adding && <span>{accountCount(entries.reduce((sum, item) => sum + countOf(item), 0))}</span>}
            <button className="pill is-quiet" onClick={() => {
              setAdding(!adding);
              setQuery("");
              root.current?.querySelector<HTMLInputElement>('[aria-label="Search providers"]')?.focus();
            }}>{adding ? "Cancel" : <><Icon name="plus" size={14} />Add provider</>}</button>
          </div>
        ) : <span>{accountCount(entries.reduce((sum, item) => sum + countOf(item), 0))}</span>}
      </div>
      {row && <Pricing brand={row.brand.id} />}
      {setup && <AddAccount methods={methods} done={() => setAdding(false)} />}
      {setup && row?.entries.map(({ cli }) => cli && !isUsable(cli) && cli.install && (
        <button key={cli.provider} className="link-button account-help" onClick={() => setAdding(false)}>Set up {cli.name} for sign-in</button>
      ))}
      {row && !setup && methods.length > 0 && <button className="pill is-quiet add-named-account" onClick={() => setAdding(true)}>Add named account</button>}
      {row && !setup && row.entries.map((entry) => <AccountDetail home={home} entry={entry} siblings={row.entries} overview={overview} key={entry.provider} />)}
      {page === OWN_AGENT && <AgentForm onAdded={setOpened} agents={overview.cli} />}
      {!page && (
        <>
          <label className="library-search">
            <Icon name="search" size={14} />
            <input type="search" aria-label="Search providers" placeholder={`Search ${rows.length} providers`} autoComplete="off" spellCheck={false} value={query} onChange={({ target }) => setQuery(target.value)} />
          </label>
          <ul className="setting-card" aria-label="Providers">
            {listed.map((item) => <Summary key={item.brand.id} row={item} open={() => open(item.brand.id)} />)}
            {!listed.length && <li className="account-empty">No matching providers</li>}
            {!wanted && !adding && !showsAll && listed.length < rows.length && (
              <li><button className="account-summary" data-action="all-providers" onClick={() => setShowsAll(true)}><b>Show all {rows.length} providers</b><Icon name="chevronDown" size={14} /></button></li>
            )}
            {overview.takesAgents && !home && (
              <li data-provider={OWN_AGENT}><button className="account-summary" onClick={() => open(OWN_AGENT)}><Icon name="plus" size={16} /><b>Add your own agent</b><Icon name="chevronRight" size={14} /></button></li>
            )}
          </ul>
        </>
      )}
      <button className="link-button account-refresh" data-action="check-providers" disabled={checking} onClick={() => void providers.load()}><Icon name="refresh" size={13} />{checking ? "Checking" : "Check again"}</button>
    </div>
  );
}

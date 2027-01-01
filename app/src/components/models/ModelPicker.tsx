import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openInApp, quickLayout } from "../../native/quick-chat";
import { accountsOf, brandOf, brandsIn, currentOf, EFFORT_NAMES, enabledOf, isConnected, listedKeyOf, needsSignIn, waysOf, whyEmpty, type Brand, type Model } from "../../core/providers/catalog";
import type { Effort, ModelChoice, Overview } from "../../core/providers/types";
import { chooseModel, clearModel, providers, toggleFavorite, useChoice, useDisabledModels, useFavorites, useProviders } from "../../ui/models";
import { useView } from "../../ui/session";
import { openSettings } from "../dialogs/settings";
import { Icon } from "../Icon";
import { keepTabInside } from "../overlays/keep-tab-inside";
import { AccountSelect } from "./AccountSelect";
import { BrandLogo } from "./BrandLogo";
import { useAccountModels } from "./useAccountModels";

const SHORTCUTS = 4;

/** `favorites`, `other` or the ID of a brand. */
type Shelf = string;

const shelfOf = ({ provider }: Pick<Model, "provider">, overview: Overview | null): Shelf => brandOf(provider, overview)?.id ?? "other";

export const manageProviders = (provider?: string) => (quickLayout ? openInApp() : openSettings("providers", provider));

const matches = ({ name, provider }: Model, query: string, overview: Overview | null) =>
  `${name} ${brandOf(provider, overview)?.name ?? provider}`.toLowerCase().includes(query);

/** A brand with a CLI can list the same model twice, once from the CLI and once from the API. */
const isApiTwin = ({ provider }: Model) => brandOf(provider)?.cli !== undefined && brandOf(provider)?.id === provider;

const focusIn = (el: Element | null | undefined, selector: string) => el?.querySelector<HTMLElement>(selector)?.focus();

/** Arrows stay in a pane and Tab stays in the picker. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const { key, currentTarget } = event;
  const active = document.activeElement;
  const horizontal = (key === "ArrowLeft" || key === "ArrowRight") && active?.matches("[data-effort]");
  if (horizontal || key === "ArrowDown" || key === "ArrowUp") {
    const pane = active?.closest("[data-pane]") ?? currentTarget.querySelector('[data-pane="models"]');
    const stops = [...(pane?.querySelectorAll<HTMLElement>("[data-stop]:not(:disabled)") ?? [])];
    const at = stops.findIndex((stop) => stop === active || active?.closest(".picker-row")?.contains(stop));
    const next = key === "ArrowDown" || key === "ArrowRight" ? at + 1 : at - 1;
    if (next < 0 && pane?.querySelector("input")) focusIn(pane, "input");
    else stops.at(next % stops.length)?.focus();
    return true;
  }
  return keepTabInside(event);
}

interface RowProps {
  readonly model: Model;
  readonly index: number;
  readonly chosen: boolean;
  readonly favorite: boolean;
  readonly onChoose: () => void;
  readonly onStar: () => void;
}

const ModelRow = ({ model, index, chosen, favorite, onChoose, onStar }: RowProps) => (
  <li className="picker-row">
    <button className="picker-model" data-stop data-model={model.key} aria-pressed={chosen} onClick={onChoose}>
      <BrandLogo provider={model.provider} />
      <span title={model.name}>{model.name}</span>
      {isApiTwin(model) && <small>API</small>}
      {index < SHORTCUTS && <kbd>Ctrl+{index + 1}</kbd>}
    </button>
    <button
      className="picker-star"
      aria-pressed={favorite}
      aria-label={favorite ? `Remove ${model.name} from favorites` : `Add ${model.name} to favorites`}
      onClick={onStar}
    >
      <Icon name="star" size={14} />
    </button>
  </li>
);

interface RailProps {
  readonly shelf: Shelf;
  readonly brands: readonly Brand[];
  readonly hasOther: boolean;
  readonly onPick: (shelf: Shelf) => void;
}

function Rail({ shelf, brands, hasOther, onPick }: RailProps) {
  const button = (id: Shelf, label: string, face: ReactNode) => (
    <button data-stop data-shelf={id} aria-label={label} aria-pressed={id === shelf} title={label} onClick={() => onPick(id)} key={id}>
      {face}
    </button>
  );
  return (
    <nav className="picker-rail" aria-label="Providers" data-pane="rail">
      {button("favorites", "Favorites", <Icon name="star" size={17} />)}
      {brands.map(({ id, name }) => button(id, name, <BrandLogo provider={id} />))}
      {hasOther && button("other", "Other", <BrandLogo provider="other" />)}
      <button data-stop data-action="manage-providers" aria-label="Manage providers" title="Manage providers" onClick={() => manageProviders()}>
        <Icon name="gear" size={17} />
      </button>
    </nav>
  );
}

interface ReasoningProps {
  readonly name: string;
  readonly model: Model | undefined;
  readonly effort: Effort | null;
  readonly account: string | undefined;
  readonly selectAccount: boolean;
}

const Reasoning = ({ name, model, effort, account, selectAccount }: ReasoningProps) => (
  <section className="picker-reasoning" aria-label="Reasoning" data-pane="reasoning">
    {selectAccount && model?.selection && <AccountSelect provider={model.provider} account={account} onChange={(id) => chooseModel(model, effort, id)} />}
    <header>
      <span>Reasoning</span>
      <span title={name}>{name}</span>
    </header>
    <div className="picker-scroll">
      {model?.efforts.map((each) => (
        <button data-stop data-effort={each} aria-pressed={each === effort} onClick={() => chooseModel(model, each, account)} key={each}>
          <span>{EFFORT_NAMES[each]}</span>
          {each === model.defaultEffort && <small>Default</small>}
          {each === effort && <Icon name="check" size={14} />}
        </button>
      ))}
      {model && !model.selection && <p>This model and its reasoning level come from agentd's own configuration.</p>}
      {model?.selection && model.efforts.length === 0 && <p>{name} has no reasoning setting.</p>}
    </div>
  </section>
);

const Notice = ({ children, action, onAction }: { children: ReactNode; action?: string; onAction?: () => void }) => (
  <div className="picker-notice">
    <p>{children}</p>
    {action && <button className="pill is-quiet" onClick={onAction}>{action}</button>}
  </div>
);

interface EmptyProps {
  readonly shelf: Shelf;
  readonly query: string;
  readonly overview: Overview;
  /** The whole picker, or this shelf, has only models that are switched off. */
  readonly off: "all" | "shelf" | null;
}

function Empty({ shelf, query, overview, off }: EmptyProps) {
  if (off === "all") return <Notice action="Choose models" onAction={() => manageProviders()}>Every model is switched off.</Notice>;
  if (query) return <Notice>No matching models</Notice>;
  if (off) return <Notice action="Choose models" onAction={() => manageProviders()}>Every model here is switched off.</Notice>;
  const brand = brandOf(shelf, overview);
  if (!brand) return <Notice>Star a model to keep it here.</Notice>;
  return <Notice action="Open provider settings" onAction={() => manageProviders()}>{whyEmpty(brand, overview)}</Notice>;
}

const SignedOut = ({ listed, overview }: { listed: readonly Model[]; overview: Overview }) =>
  overview.cli
    .filter((cli) => needsSignIn(cli) && listed.some(({ provider }) => provider === cli.provider))
    .map(({ provider, name }) => (
      <Notice action="Sign in" onAction={() => manageProviders(provider)} key={provider}>
        {accountsOf(overview, provider).some((each) => !each.isDefault)
          ? `The default ${name} account is signed out. Choose another account or sign in.`
          : `${name} is signed out, so its models can't answer yet.`}
      </Notice>
    ));

interface CleanupPicker {
  readonly choice: ModelChoice | undefined;
  readonly onPick: (model: Model | undefined) => void;
}

export function ModelPicker({ cleanup }: { cleanup?: CleanupPicker }) {
  const root = useRef<HTMLDivElement>(null);
  const { overview, checking, trouble } = useProviders();
  const saved = useFavorites();
  const disabled = useDisabledModels();
  const [picked, setPicked] = useState<Shelf | null>(() => (saved.length ? "favorites" : null));
  const [search, setSearch] = useState("");
  useEffect(() => void providers.load(), []);

  const chat = useChoice();
  const choice = cleanup ? cleanup.choice : chat;
  const catalog = useAccountModels(overview, choice, !cleanup);
  const models = catalog.models.filter((model) => !cleanup || model.selection);
  const favorites = saved.map((key) => listedKeyOf(key, models));
  const current = cleanup && !choice ? null : currentOf(choice, overview);
  const hasOverride = useView(({ prefs }) => !!prefs.model && !prefs.picksModel);
  const effort = current?.effort ?? null;
  const listedChoice = models.find(({ key }) => key === current?.key);
  // A changed default may no longer list the model of a saved account. Keep its account control reachable.
  const provider = choice?.provider ?? overview?.configured.provider;
  const modelId = choice?.model ?? overview?.configured.model;
  const hasAccounts = choice?.account || (overview && accountsOf(overview, provider).some((each) => !each.isDefault));
  const selected = listedChoice?.selection || !hasAccounts || !current || !provider || !modelId ? listedChoice : {
    ...current, selection: { provider, model: modelId }, isConfigured: !choice,
    efforts: effort ? [effort] : [], defaultEffort: effort,
  };
  const enabled = enabledOf(models, disabled);
  const initial = current ?? currentOf(chat, overview);
  const first = cleanup && !enabled.some(({ key }) => key === initial?.key) ? enabled[0] : initial;
  const brands = overview ? brandsIn(overview, waysOf(overview).map(({ provider }) => provider).filter((each) => isConnected(overview, each))) : [];
  const hasOther = models.some((model) => shelfOf(model, overview) === "other");
  const shelves: readonly Shelf[] = [...brands.map(({ id }) => id), ...(hasOther ? ["other"] : [])];
  const own = first && shelfOf(first, overview);
  const shelf = picked ?? (own && (!overview || shelves.includes(own)) ? own : shelves[0] ?? "favorites");
  const api = catalog.apis.find(({ provider }) => shelf === "favorites" ? provider === choice?.provider : shelfOf({ provider }, overview) === shelf);
  const browsing = api && (catalog.accountFor(api.provider) ?? "") !== (api.provider === choice?.provider ? choice.account ?? "" : "");
  const query = search.trim().toLowerCase();
  const accountStatus = (api || query) && catalog.status;
  const isOnShelf = (model: Model) => (shelf === "favorites" ? favorites.includes(model.key) : shelfOf(model, overview) === shelf);
  const listed = enabled.filter((model) => (query ? matches(model, query, overview) : isOnShelf(model)));
  const off = models.length && enabled.length === 0 ? "all" : models.some(isOnShelf) ? "shelf" : null;

  const pickModel = (model: Model) => {
    if (cleanup) cleanup.onPick(model);
    else {
      chooseModel(model, model.isConfigured ? null : effort, catalog.accountFor(model.provider));
      if (model.provider !== api?.provider) catalog.select();
    }
  };
  const restoreDefaults = () => {
    catalog.select();
    clearModel();
    focusIn(root.current, "input");
  };
  const pickShelf = (next: Shelf) => {
    catalog.select();
    setPicked(next);
    setSearch("");
    focusIn(root.current, "input");
  };
  const star = ({ key }: Model) => {
    toggleFavorite(saved[favorites.indexOf(key)] ?? key);
    /* The row leaves this shelf with the focus in it, and Escape only works while the focus is in the menu. */
    if (shelf === "favorites" && !query) focusIn(root.current, "input");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const { key, ctrlKey, altKey, metaKey, shiftKey, target } = event;
    if (target instanceof HTMLSelectElement && key !== "Tab") return;
    const plainCtrl = ctrlKey && !altKey && !metaKey && !shiftKey;
    const nth = plainCtrl && /^[1-9]$/.test(key) ? Number(key) - 1 : key === "Enter" && target instanceof HTMLInputElement ? 0 : null;
    if (nth !== null) {
      const model = nth < SHORTCUTS ? listed[nth] : undefined;
      if (model) pickModel(model);
    } else if (!moveFocus(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  if (overview && !cleanup && shelves.length === 0) {
    return (
      <div className="picker is-empty" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
        <Notice action="Open Providers" onAction={() => manageProviders()}><b>No providers connected</b> Sign in to one to see its models.</Notice>
      </div>
    );
  }

  return (
    <div className="picker" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
      <Rail shelf={shelf} brands={brands} hasOther={hasOther} onPick={pickShelf} />
      <section className="picker-models" aria-label="Models" data-pane="models" aria-busy={checking}>
        <label className="picker-search">
          <Icon name="search" size={15} />
          <input
            type="text"
            aria-label="Search models"
            placeholder="Search models..."
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={({ target }) => setSearch(target.value)}
          />
        </label>
        {api && <AccountSelect label="API account" provider={api.provider} account={catalog.accountFor(api.provider)} onChange={(account) => catalog.select({ provider: api.provider, account })} />}
        <div className="picker-scroll">
          {accountStatus && <div role="status"><Notice {...(catalog.retry && { action: "Try again", onAction: catalog.retry })}>{accountStatus}</Notice></div>}
          {browsing && !catalog.status && <p className="picker-notice" role="status">Choose a model to use this account.</p>}
          {cleanup && !query && (
            <button className="picker-model picker-inherit" data-stop aria-pressed={!choice} onClick={() => cleanup.onPick(undefined)}>
              <Icon name="bot" size={16} />
              <span>Same as the chat</span>
              {!choice && <Icon name="check" size={14} />}
            </button>
          )}
          {trouble && <Notice action="Try again" onAction={() => void providers.load()}>{trouble}</Notice>}
          {!overview && !trouble && <Notice>Checking your providers</Notice>}
          {overview && <SignedOut listed={listed} overview={overview} />}
          <ul>
            {listed.map((model, index) => (
              <ModelRow
                model={model}
                index={index}
                chosen={model.key === current?.key && !(browsing && model.provider === api?.provider)}
                favorite={favorites.includes(model.key)}
                onChoose={() => pickModel(model)}
                onStar={() => star(model)}
                key={model.key}
              />
            ))}
          </ul>
          {overview && !accountStatus && listed.length === 0 && <Empty shelf={shelf} query={query} overview={overview} off={off} />}
        </div>
        {!cleanup && hasOverride && <button className="pill is-quiet" data-stop data-action="use-bot-defaults" onClick={restoreDefaults}>Use Bot defaults</button>}
      </section>
      {!cleanup && <Reasoning selectAccount={!catalog.apis.some((api) => api.provider === selected?.provider)} account={choice?.account} name={current?.name ?? ""} model={browsing && selected?.provider === api?.provider ? undefined : selected} effort={effort} />}
    </div>
  );
}

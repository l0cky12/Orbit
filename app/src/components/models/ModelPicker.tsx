import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openInOrbit, quickLayout } from "../../native/quick-chat";
import { brandOf, brands, chosenKey, EFFORT_NAMES, modelsOf, whyEmpty, type Brand, type BrandId, type Model } from "../../core/providers/catalog";
import type { Effort, Overview } from "../../core/providers/types";
import { chooseModel, providers, toggleFavorite, useChoice, useFavorites, useProviders } from "../../ui/models";
import { openMenu } from "../../ui/overlay-state";
import { openSettings } from "../dialogs/settings";
import { Icon } from "../Icon";
import { BrandLogo } from "./BrandLogo";

const SHORTCUTS = 4;

type Shelf = "favorites" | BrandId | "other";

const shelfOf = ({ provider }: Model): Shelf => brandOf(provider)?.id ?? "other";

const manageProviders = () => (quickLayout ? openInOrbit() : openSettings("providers"));

const matches = ({ name, provider }: Model, query: string) =>
  `${name} ${brandOf(provider)?.name ?? provider}`.toLowerCase().includes(query);

const focusIn = (el: Element | null | undefined, selector: string) => el?.querySelector<HTMLElement>(selector)?.focus();

/** Arrows stay in the pane, and Tab stays in the picker, because the menu around it treats all buttons as one list. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const { key, shiftKey, currentTarget } = event;
  const active = document.activeElement;
  if (key === "ArrowDown" || key === "ArrowUp") {
    const pane = active?.closest("[data-pane]") ?? currentTarget.querySelector('[data-pane="models"]');
    const stops = [...(pane?.querySelectorAll<HTMLElement>("[data-stop]:not(:disabled)") ?? [])];
    const at = stops.findIndex((stop) => stop === active || active?.closest(".picker-row")?.contains(stop));
    const next = key === "ArrowDown" ? at + 1 : at - 1;
    if (next < 0 && pane?.querySelector("input")) focusIn(pane, "input");
    else stops.at(next % stops.length)?.focus();
    return true;
  }
  if (key !== "Tab") return false;
  const stops = [...currentTarget.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];
  const [edge, other] = shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
  if (active !== edge) {
    event.stopPropagation();
    return false;
  }
  other?.focus();
  return true;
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
      <BrandLogo provider={model.provider} badged />
      <span>{model.name}</span>
      {index < SHORTCUTS && <kbd>Ctrl+{index + 1}</kbd>}
    </button>
    <button
      className="picker-star"
      aria-pressed={favorite}
      aria-label={favorite ? `Remove ${model.name} from favorites` : `Add ${model.name} to favorites`}
      onClick={onStar}
    >
      <Icon name="star" size={15} />
    </button>
  </li>
);

interface RailProps {
  readonly shelf: Shelf;
  readonly hasOther: boolean;
  readonly onPick: (shelf: Shelf) => void;
}

function Rail({ shelf, hasOther, onPick }: RailProps) {
  const button = (id: Shelf, label: string, face: ReactNode) => (
    <button data-stop data-shelf={id} aria-label={label} aria-pressed={id === shelf} title={label} onClick={() => onPick(id)} key={id}>
      {face}
    </button>
  );
  return (
    <nav className="picker-rail" aria-label="Providers" data-pane="rail">
      {button("favorites", "Favorites", <Icon name="star" size={22} />)}
      {brands.map(({ id, name }) => button(id, name, <BrandLogo provider={id} badged />))}
      {hasOther && button("other", "Other", <BrandLogo provider="other" />)}
      <button data-stop data-action="manage-providers" aria-label="Manage providers" title="Manage providers" onClick={manageProviders}>
        <Icon name="plus" size={22} />
      </button>
    </nav>
  );
}

interface ReasoningProps {
  readonly name: string;
  readonly model: Model | undefined;
  readonly effort: Effort | null;
}

const Reasoning = ({ name, model, effort }: ReasoningProps) => (
  <section className="picker-reasoning" aria-label="Reasoning" data-pane="reasoning">
    <header>
      <span>Reasoning</span>
      <span title={name}>{name}</span>
    </header>
    {model?.efforts.map((each) => (
      <button data-stop data-effort={each} aria-pressed={each === effort} onClick={() => chooseModel(model, each)} key={each}>
        <span>{EFFORT_NAMES[each]}</span>
        {each === model.defaultEffort && <small>Default</small>}
        {each === effort && <Icon name="check" size={16} />}
      </button>
    ))}
    {model && !model.selection && <p>This model and its reasoning level come from agentd's own configuration.</p>}
    {model?.selection && model.efforts.length === 0 && <p>{name} has no reasoning setting.</p>}
  </section>
);

const Notice = ({ children, action, onAction }: { children: ReactNode; action?: string; onAction?: () => void }) => (
  <div className="picker-notice">
    <p>{children}</p>
    {action && <button className="pill is-quiet" onClick={onAction}>{action}</button>}
  </div>
);

function Empty({ shelf, query, overview }: { shelf: Shelf; query: string; overview: Overview }) {
  if (query) return <Notice>No matching models</Notice>;
  const brand = brands.find(({ id }) => id === shelf);
  if (!brand) return <Notice>Star a model to keep it here.</Notice>;
  return <Notice action="Open provider settings" onAction={manageProviders}>{whyEmpty(brand, overview)}</Notice>;
}

function SignedOut({ brand, overview }: { brand: Brand | undefined; overview: Overview }) {
  const cli = overview.cli.find(({ provider }) => provider === brand?.cli);
  if (!cli || cli.signedIn !== false || cli.models.length === 0) return null;
  return <Notice action="Sign in" onAction={manageProviders}>{cli.name} is signed out, so its models can't answer yet.</Notice>;
}

export function ModelPicker() {
  const root = useRef<HTMLDivElement>(null);
  const { overview, checking, trouble } = useProviders();
  const favorites = useFavorites();
  const choice = useChoice();
  const [picked, setPicked] = useState<Shelf | null>(() => (favorites.length ? "favorites" : null));
  const [search, setSearch] = useState("");
  useEffect(() => void providers.load(), []);

  const models = overview ? modelsOf(overview) : [];
  const active = chosenKey(choice, overview);
  const activeModel = models.find(({ key }) => key === active);
  const shelf = picked ?? brandOf(choice?.provider ?? overview?.configured.provider ?? "")?.id ?? (overview ? "other" : "favorites");
  const effort = choice ? choice.effort ?? null : overview?.configured.effort ?? null;
  const query = search.trim().toLowerCase();
  const listed = models.filter((model) => {
    if (query) return matches(model, query);
    return shelf === "favorites" ? favorites.includes(model.key) : shelfOf(model) === shelf;
  });

  const pickShelf = (next: Shelf) => {
    setPicked(next);
    setSearch("");
    focusIn(root.current, "input");
  };
  const star = ({ key }: Model) => {
    toggleFavorite(key);
    /* The row leaves this shelf with the focus in it, and Escape only works while the focus is in the menu. */
    if (shelf === "favorites" && !query) focusIn(root.current, "input");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key, ctrlKey, altKey, metaKey, shiftKey, target } = event;
    const plainCtrl = ctrlKey && !altKey && !metaKey && !shiftKey;
    const nth = plainCtrl && /^[1-9]$/.test(key) ? Number(key) - 1 : key === "Enter" && target instanceof HTMLInputElement ? 0 : null;
    if (nth !== null) {
      const model = nth < SHORTCUTS ? listed[nth] : undefined;
      if (model) chooseModel(model, effort);
    } else if (!moveFocus(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="picker" ref={root} onKeyDown={onKeyDown}>
      <Rail shelf={shelf} hasOther={models.some((model) => shelfOf(model) === "other")} onPick={pickShelf} />
      <section className="picker-models" aria-label="Models" data-pane="models" aria-busy={checking}>
        <label className="picker-search">
          <Icon name="search" size={19} />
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
        {trouble && <Notice action="Try again" onAction={() => void providers.load()}>{trouble}</Notice>}
        {!overview && !trouble && <Notice>Checking your providers</Notice>}
        {overview && !query && <SignedOut brand={brands.find(({ id }) => id === shelf)} overview={overview} />}
        <ul>
          {listed.map((model, index) => (
            <ModelRow
              model={model}
              index={index}
              chosen={model.key === active}
              favorite={favorites.includes(model.key)}
              onChoose={() => chooseModel(model, effort)}
              onStar={() => star(model)}
              key={model.key}
            />
          ))}
        </ul>
        {overview && listed.length === 0 && <Empty shelf={shelf} query={query} overview={overview} />}
      </section>
      <Reasoning name={choice?.name ?? activeModel?.name ?? ""} model={activeModel} effort={effort} />
    </div>
  );
}

export function PickerTrigger() {
  const { overview } = useProviders();
  const choice = useChoice();
  const configured = overview?.configured;
  const name = choice?.name ?? configured?.model ?? "Default model";
  const effort = choice ? choice.effort : configured?.effort;
  const open = (anchor: HTMLElement) =>
    openMenu(anchor, [{ body: <ModelPicker /> }], {
      side: "above",
      frame: anchor.closest("form"),
      lift: 13,
      className: "picker-menu",
      label: "Choose a model",
    });
  return (
    <button
      type="button"
      className="picker-trigger"
      data-action="model-picker"
      aria-label={`Model: ${name}${effort ? `, ${EFFORT_NAMES[effort]} reasoning` : ""}`}
      aria-haspopup="dialog"
      onClick={({ currentTarget }) => open(currentTarget)}
    >
      <BrandLogo provider={choice?.provider ?? configured?.provider ?? ""} />
      <span>{effort ? `${name} · ${EFFORT_NAMES[effort]}` : name}</span>
      <Icon name="chevronUp" size={12} />
    </button>
  );
}

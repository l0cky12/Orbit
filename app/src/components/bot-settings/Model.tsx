import { useEffect, useState } from "react";
import { currentOf, EFFORT_NAMES, modelsOf, nameOf, noModelName, selectionOf, shortNameOf, type Model } from "../../core/providers/catalog";
import { EFFORTS, type Effort, type ModelChoice, type Overview, type Selection } from "../../core/providers/types";
import type { Bot } from "../../core/types";
import { cx } from "../../lib/cx";
import { providers, useCommonChoice, useProviders } from "../../ui/models";
import { closeMenus, openMenu } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { Icon } from "../Icon";
import { AccountSelect } from "../models/AccountSelect";
import { BrandLogo } from "../models/BrandLogo";
import { useAccountModels } from "../models/useAccountModels";
import { MenuBody, MenuSearch, SEARCH_FROM, Setting } from "./Setting";

type Save = (selection: Selection) => void;

/** The model that answers. One that no provider lists right now keeps its row and its reasoning level. */
function modelOf(choice: ModelChoice | undefined, overview: Overview | null) {
  const current = currentOf(choice, overview);
  if (!current) return null;
  const listed = overview ? modelsOf(overview).find(({ key }) => key === current.key) : undefined;
  return { ...current, name: shortNameOf(current.name), efforts: listed?.efforts ?? [], defaultEffort: listed?.defaultEffort ?? null, isListed: !!listed?.selection, selection: choice ? selectionOf(choice) : listed?.selection };
}

/** A Bot without a model of its own shows the one that its chat uses. */
function useAnswering(selection: Selection | undefined) {
  const { overview } = useProviders();
  const common = useCommonChoice();
  return modelOf(selection ? { ...selection, name: selection.model } : common, overview);
}

const makerOf = (provider: string, overview: Overview | null) =>
  nameOf(provider, overview) ?? provider;

interface ChoiceProps {
  readonly provider: string;
  readonly name: string;
  readonly note: string;
  readonly chosen: boolean;
  readonly value: string;
  readonly onChoose: () => void;
}
const Choice = ({ provider, name, note, chosen, value, onChoose }: ChoiceProps) => (
  <button type="button" className="bot-choice" data-stop data-model={value} aria-pressed={chosen} onClick={onChoose}>
    <i className="bot-tile"><BrandLogo provider={provider} /></i>
    <span><b>{name}</b><small>{note}</small></span>
    {chosen && <Icon name="check" size={16} />}
  </button>
);

function ModelMenu({ botId, save }: { botId: string; save: Save }) {
  const { overview, trouble } = useProviders();
  const selection = useWorld((world) => world.bots.find(({ id }) => id === botId)?.selection);
  const [query, setQuery] = useState("");
  const own = useAnswering(selection);
  const catalog = useAccountModels(overview, selection);
  const models = catalog.models.filter((model) => model.selection);
  const chosen = (key: string) => key === own?.key && (!selection || (catalog.accountFor(selection.provider) ?? "") === (selection.account ?? ""));
  const wanted = query.trim().toLowerCase();
  const shown = models.filter(({ name, provider }) => `${name} ${makerOf(provider, overview)}`.toLowerCase().includes(wanted));
  const done = (next: Selection) => {
    save(next);
    closeMenus({ restoreFocus: true });
  };
  const choose = ({ key, selection: picked, efforts }: Model) => {
    if (!picked || (selection && chosen(key))) return closeMenus({ restoreFocus: true });
    const effort = selection?.effort;
    const account = catalog.accountFor(picked.provider);
    done({
      provider: picked.provider, model: picked.model,
      ...(account && { account }),
      ...(effort && efforts.includes(effort) && { effort }),
    });
  };
  const changeAccount = (account: string) => {
    if (!selection) return;
    const { account: _before, ...rest } = selection;
    save({ ...rest, ...(account && { account }) });
  };
  const searches = models.length >= SEARCH_FROM || Boolean(query);
  return (
    <MenuBody>
      {searches && <MenuSearch label="Search models" value={query} onChange={setQuery} />}
      <div className={cx("bot-menu-list", searches && "is-long")}>
        {catalog.apis.map(({ provider }) => (
          <AccountSelect key={provider} label={`${makerOf(provider, overview)} API account`} provider={provider} account={catalog.accountFor(provider)} onChange={(account) => catalog.select({ provider, account })} />
        ))}
        {catalog.status && <p role="status">{catalog.status} {catalog.retry && <button className="link-button" onClick={catalog.retry}>Try again</button>}</p>}
        {!wanted && selection && own && !own.isListed && !models.some(({ key }) => key === own.key) && (
          <Choice provider={own.provider} name={own.name} note={overview ? "Not available right now" : makerOf(own.provider, overview)} chosen value={own.key} onChoose={() => closeMenus({ restoreFocus: true })} />
        )}
        {shown.map((model) => (
          <Choice key={model.key} provider={model.provider} name={shortNameOf(model.name)} note={makerOf(model.provider, overview)} chosen={Boolean(chosen(model.key))} value={model.key} onChoose={() => choose(model)} />
        ))}
        {!overview && <p role="status">{trouble ?? "Checking your providers…"}</p>}
        {wanted && !shown.length && <p>No matching models</p>}
      </div>
      {selection && !catalog.apis.some(({ provider }) => provider === selection.provider) && <AccountSelect provider={selection.provider} account={selection.account} onChange={changeAccount} />}
      <p className="bot-menu-note">A model you pick in the chat comes first.</p>
    </MenuBody>
  );
}

const Level = ({ effort }: { effort: Effort | null }) => (
  <i className="bot-level">{EFFORTS.map((each, index) => <i className={cx(effort && index <= EFFORTS.indexOf(effort) && "is-on")} key={each} />)}</i>
);

export function ModelSettings({ bot, save }: { bot: Bot; save: Save }) {
  const { overview } = useProviders();
  useEffect(() => {
    if (!providers.get().overview) void providers.load();
  }, []);
  const { selection } = bot;
  const own = useAnswering(selection);
  const effort = own?.effort;
  const setEffort = (next: Effort | null) => {
    if (!own?.selection) return;
    const { effort: _before, ...rest }: Selection = own.selection;
    save({ ...rest, ...(next && { effort: next }) });
  };
  const openLevels = (anchor: HTMLElement) => own && openMenu(anchor, [
    { label: "Default", checked: !effort, run: () => setEffort(null), ...(own.defaultEffort && { value: EFFORT_NAMES[own.defaultEffort] }) },
    ...own.efforts.map((each) => ({ label: EFFORT_NAMES[each], checked: each === effort, run: () => setEffort(each) })),
  ], { width: 220 });
  return (
    <>
      <Setting
        name="model" label="Model" value={own?.name ?? noModelName(overview)} opens="dialog"
        picture={<i className="bot-tile">{own ? <BrandLogo provider={own.provider} /> : <span className="skydocked-mark" />}</i>}
        onOpen={(anchor) => openMenu(anchor, [{ body: <ModelMenu botId={bot.id} save={save} /> }], { width: 320, className: "bot-menu-frame", dialogLabel: "Model" })}
      />
      <Setting
        name="reasoning" label="Reasoning" value={effort ? EFFORT_NAMES[effort] : "Default"} opens="menu"
        picture={<Level effort={effort ?? own?.defaultEffort ?? null} />} disabled={!own?.selection || !own.efforts.length} onOpen={openLevels}
      />
    </>
  );
}

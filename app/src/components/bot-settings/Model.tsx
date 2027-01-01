import { useEffect, useState } from "react";
import { currentOf, EFFORT_NAMES, modelsOf, nameOf, shortNameOf, type Model } from "../../core/providers/catalog";
import { EFFORTS, type Effort, type Overview, type Selection } from "../../core/providers/types";
import type { Bot } from "../../core/types";
import { cx } from "../../lib/cx";
import { providers, useProviders } from "../../ui/models";
import { closeMenus, openMenu } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { Icon } from "../Icon";
import { AccountSelect } from "../models/AccountSelect";
import { BrandLogo } from "../models/BrandLogo";
import { useAccountModels } from "../models/useAccountModels";
import { MenuBody, MenuSearch, SEARCH_FROM, Setting } from "./Setting";

type Save = (selection: Selection | undefined) => void;

/** The Bot's own model. A model that no provider lists right now keeps its row and its reasoning level. */
function ownModel(selection: Selection | undefined, overview: Overview | null) {
  if (!selection) return null;
  const current = currentOf({ ...selection, name: selection.model }, overview)!;
  const listed = overview ? modelsOf(overview).find(({ key }) => key === current.key) : undefined;
  return { ...current, name: shortNameOf(current.name), efforts: listed?.efforts ?? [], defaultEffort: listed?.defaultEffort ?? null, isListed: !!listed?.selection };
}

const makerOf = (provider: string, overview: Overview | null) =>
  nameOf(provider, overview) ?? provider;

interface ChoiceProps {
  readonly provider: string | null;
  readonly name: string;
  readonly note: string;
  readonly chosen: boolean;
  readonly value: string;
  readonly onChoose: () => void;
}
const Choice = ({ provider, name, note, chosen, value, onChoose }: ChoiceProps) => (
  <button type="button" className="bot-choice" data-stop data-model={value} aria-pressed={chosen} onClick={onChoose}>
    <i className="bot-tile">{provider === null ? <span className="skydocked-mark" /> : <BrandLogo provider={provider} />}</i>
    <span><b>{name}</b><small>{note}</small></span>
    {chosen && <Icon name="check" size={16} />}
  </button>
);

function ModelMenu({ botId, save }: { botId: string; save: Save }) {
  const { overview, trouble } = useProviders();
  const selection = useWorld((world) => world.bots.find(({ id }) => id === botId)?.selection);
  const [query, setQuery] = useState("");
  const own = ownModel(selection, overview);
  const catalog = useAccountModels(overview, selection);
  const models = catalog.models.filter((model) => model.selection);
  const chosen = (key: string) => key === own?.key && selection && (catalog.accountFor(selection.provider) ?? "") === (selection.account ?? "");
  const wanted = query.trim().toLowerCase();
  const shown = models.filter(({ name, provider }) => `${name} ${makerOf(provider, overview)}`.toLowerCase().includes(wanted));
  const done = (next: Selection | undefined) => {
    save(next);
    closeMenus({ restoreFocus: true });
  };
  const choose = ({ key, selection: picked, efforts }: Model) => {
    if (!picked || chosen(key)) return closeMenus({ restoreFocus: true });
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
        {!wanted && <Choice provider={null} name="Default model" note={currentOf(undefined, overview)?.name ?? "Set in agentd"} chosen={!selection} value="" onChoose={() => done(undefined)} />}
        {!wanted && own && !own.isListed && !models.some(({ key }) => key === own.key) && (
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
  const own = ownModel(selection, overview);
  const effort = selection?.effort;
  const setEffort = (next: Effort | null) => {
    if (!selection) return;
    const { effort: _before, ...rest } = selection;
    save({ ...rest, ...(next && { effort: next }) });
  };
  const openLevels = (anchor: HTMLElement) => own && openMenu(anchor, [
    { label: "Default", checked: !effort, run: () => setEffort(null), ...(own.defaultEffort && { value: EFFORT_NAMES[own.defaultEffort] }) },
    ...own.efforts.map((each) => ({ label: EFFORT_NAMES[each], checked: each === effort, run: () => setEffort(each) })),
  ], { width: 220 });
  return (
    <>
      <Setting
        name="model" label="Model" value={own?.name ?? "Default model"} opens="dialog"
        picture={<i className="bot-tile">{own ? <BrandLogo provider={own.provider} /> : <span className="skydocked-mark" />}</i>}
        onOpen={(anchor) => openMenu(anchor, [{ body: <ModelMenu botId={bot.id} save={save} /> }], { width: 320, className: "bot-menu-frame", dialogLabel: "Model" })}
      />
      <Setting
        name="reasoning" label="Reasoning" value={effort ? EFFORT_NAMES[effort] : "Default"} opens="menu"
        picture={<Level effort={effort ?? own?.defaultEffort ?? null} />} disabled={!own?.efforts.length} onOpen={openLevels}
      />
    </>
  );
}

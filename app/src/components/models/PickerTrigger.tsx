import { accountsOf, currentOf, EFFORT_NAMES, shortNameOf } from "../../core/providers/catalog";
import { openMenu } from "../../ui/overlay-state";
import { useChoice, useProviders } from "../../ui/models";
import { useView } from "../../ui/session";
import type { Prefs } from "../../ui/state";
import { Icon } from "../Icon";
import { BrandLogo } from "./BrandLogo";
import { ModelPicker } from "./ModelPicker";

const openPicker = (anchor: HTMLElement) =>
  openMenu(anchor, [{ body: <ModelPicker /> }], {
    side: "above",
    frame: anchor.closest("form"),
    lift: 13,
    alignEnd: true,
    className: "picker-menu",
    dialogLabel: "Choose a model",
  });

/** Opens the picker of the composer from somewhere else in the chat. */
export function openChatPicker() {
  const trigger = document.querySelector<HTMLElement>('.composer [data-action="model-picker"]');
  if (trigger) openPicker(trigger);
}

export function PickerTrigger({ look }: { look?: NonNullable<Prefs["selector"]> }) {
  const { overview } = useProviders();
  const choice = useChoice();
  const current = currentOf(choice, overview);
  const accounts = overview?.accounts && accountsOf(overview, current?.provider);
  const account = accounts?.find((each) => choice?.account ? each.id === choice.account : each.isDefault);
  const suffix = choice?.account || (accounts && accounts.length > 1) ? ` · ${account?.label ?? (overview ? "Account unavailable" : "…")}` : "";
  const saved = useView((v) => v.prefs.selector ?? "a");
  const shown = look ?? saved;
  const name = current?.name ?? (!overview?.connected ? "Default model" : overview.connected.length ? "Choose a model" : "Connect a provider");
  const effort = current?.effort && EFFORT_NAMES[current.effort];
  const label = `${name}${suffix}${effort ? `, ${effort} reasoning` : ""}`;
  return (
    <button
      type="button"
      className="picker-trigger"
      data-action="model-picker"
      data-look={shown}
      data-tip={label}
      data-tip-end=""
      aria-label={`Model: ${label}`}
      aria-haspopup="dialog"
      onClick={({ currentTarget }) => openPicker(currentTarget)}
    >
      {shown !== "c" && <BrandLogo provider={current?.provider ?? ""} />}
      {shown !== "b" && <span>{shortNameOf(name)}</span>}
      {shown !== "b" && suffix && <span className="picker-account">{suffix.trim()}</span>}
      {shown === "c" && effort && <small>{effort}</small>}
      {shown === "c" && <Icon name="chevronUp" size={11} />}
    </button>
  );
}

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { IconName } from "../../lib/icon-paths";
import { Icon } from "../Icon";
import { keepTabInside } from "../overlays/keep-tab-inside";

interface SettingProps {
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly picture: ReactNode;
  /** A menu opens here. Everything else opens on top of the page. */
  readonly opens?: "menu" | "dialog";
  readonly disabled?: boolean;
  readonly onOpen: (anchor: HTMLElement) => void;
}

export const Setting = ({ name, label, value, picture, opens, disabled, onOpen }: SettingProps) => (
  <button type="button" className="bot-setting" data-setting={name} disabled={disabled} aria-haspopup={opens} onClick={({ currentTarget }) => onOpen(currentTarget)}>
    <span className="bot-picture" aria-hidden="true">{picture}</span>
    <span className="bot-setting-text">
      <small>{label}</small>
      <b><span>{value}</span>{!disabled && <Icon name={opens ? "chevronDown" : "chevronRight"} size={13} />}</b>
    </span>
  </button>
);

export const IconTile = ({ name }: { name: IconName }) => <i className="bot-tile"><Icon name={name} size={18} /></i>;

/** The arrows move between the choices, and Tab stays in the menu. */
function moveInMenu(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (step && event.target instanceof HTMLSelectElement) return;
  if (step) {
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-stop]")];
    const at = stops.findIndex((stop) => stop === document.activeElement);
    stops.at(at < 0 ? (step > 0 ? 0 : -1) : (at + step) % stops.length)?.focus();
  } else if (!keepTabInside(event)) return;
  event.preventDefault();
  event.stopPropagation();
}

export function MenuBody({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = ["input", '[aria-pressed="true"]', "[data-stop]"].map((stop) => body.current?.querySelector<HTMLElement>(stop)).find(Boolean);
    first?.focus();
  }, []);
  return <div className="bot-menu" ref={body} onKeyDown={moveInMenu}>{children}</div>;
}

/** A shorter list needs no search. */
export const SEARCH_FROM = 8;

export const MenuSearch = ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) => (
  <label className="bot-menu-search">
    <Icon name="search" size={16} />
    <input type="text" aria-label={label} placeholder={label} autoComplete="off" spellCheck={false} value={value} onChange={({ target }) => onChange(target.value)} />
  </label>
);

import type { KeyboardEvent, ReactNode } from "react";
import { openMenu } from "../../ui/overlay-state";
import { useView, view } from "../../ui/session";
import type { Prefs, Toggle } from "../../ui/state";
import { cssVars } from "../Avatar";
import { Icon } from "../Icon";
import { Switch } from "../Switch";

export const Section = ({ title, children }: { title?: string; children: ReactNode }) => (
  <section>
    {title && <h3>{title}</h3>}
    <div className="setting-card">{children}</div>
  </section>
);

interface RowProps {
  label: ReactNode;
  note?: ReactNode;
  source?: string;
  lead?: ReactNode;
  children?: ReactNode;
}
export const Row = ({ label, note, source, lead, children }: RowProps) => (
  <div className="setting-row">
    {lead}
    <span>
      <b>{label}</b>
      {note && <small>{note}</small>}
      {source && <code>{source}</code>}
    </span>
    {children}
  </div>
);

export const Fact = ({ label, value, note, lead }: Omit<RowProps, "children"> & { value: string }) => (
  <Row label={label} note={note} lead={lead}>
    <span className="fact">{value}</span>
  </Row>
);

export const setPref = <K extends keyof Prefs>(key: K, value: Prefs[K]) => view.set({ prefs: { ...view.get().prefs, [key]: value } });

export function ToggleRow({ label, name, note }: { label: string; name: Toggle; note?: string | undefined }) {
  const on = useView((v) => v.prefs[name]);
  return (
    <Row label={label} note={note}>
      <Switch large on={on} label={label} data={{ "data-toggle": name }} onToggle={() => setPref(name, !on)} />
    </Row>
  );
}

export interface Choice<T> {
  readonly value: T;
  readonly label: string;
}
interface PickProps<T> {
  label: string;
  name: string;
  choices: readonly Choice<T>[];
  value: T;
  onPick: (value: T) => void;
  disabled?: boolean;
}
export function PickButton<T>({ label, name, choices, value, onPick, disabled }: PickProps<T>) {
  const entries = choices.map((choice) => ({ label: choice.label, checked: choice.value === value, run: () => onPick(choice.value) }));
  const chosen = choices.find((choice) => choice.value === value)?.label;
  return (
    <button
      type="button"
      className="select"
      data-pick={name}
      disabled={disabled}
      aria-haspopup="menu"
      aria-label={`${label}: ${chosen}`}
      onClick={(event) => openMenu(event.currentTarget, entries, { side: "end", width: 170 })}
    >
      {chosen}
      <Icon name="chevronDown" size={13} />
    </button>
  );
}

export const PickRow = <T,>({ note, ...pick }: PickProps<T> & { note?: string }) => (
  <Row label={pick.label} note={note}>
    <PickButton {...pick} />
  </Row>
);

export interface Swatch<T> extends Choice<T> {
  readonly tone: string;
}

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

function moveSwatch(event: KeyboardEvent<HTMLElement>) {
  const step = STEPS[event.key];
  if (!step) return;
  const swatches = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const next = swatches.at((swatches.findIndex((swatch) => swatch === event.target) + step) % swatches.length);
  next?.focus();
  next?.click();
  event.preventDefault();
}

export function SwatchRow<T>({ label, name, choices, value, onPick }: Omit<PickProps<T>, "choices"> & { choices: readonly Swatch<T>[] }) {
  const chosen = choices.find((choice) => choice.value === value);
  return (
    <Row label={label} note={chosen?.label}>
      <div
        className="swatches" role="radiogroup" aria-label={label} data-pick={name} onKeyDown={moveSwatch}
        style={{ flexWrap: "wrap", justifyContent: "flex-end", maxWidth: "60%", gap: 10, margin: 0, padding: 0, border: 0 }}
      >
        {choices.map((choice) => (
          <button
            key={choice.label}
            type="button"
            role="radio"
            aria-checked={choice === chosen}
            aria-label={choice.label}
            title={choice.label}
            tabIndex={choice === chosen ? 0 : -1}
            style={cssVars({ "--tone": choice.tone })}
            onClick={() => onPick(choice.value)}
          />
        ))}
      </div>
    </Row>
  );
}

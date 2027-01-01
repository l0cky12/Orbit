import { useState, type ReactNode } from "react";
import type { Model } from "../../core/providers/catalog";
import { toggleModel, useDisabledModels } from "../../ui/models";
import { BrandLogo } from "../models/BrandLogo";
import { Icon } from "../Icon";
import { Switch } from "../Switch";

export type Tone = "good" | "wait" | "bad" | "quiet";

export const Chip = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className="provider-chip" data-tone={tone}>{children}</span>
);

const FILTER_FROM = 9;

function ModelSwitches({ id, name, models }: { id: string; name: string; models: readonly Model[] }) {
  const disabled = useDisabledModels();
  const [filter, setFilter] = useState("");
  const wanted = filter.trim().toLowerCase();
  const shown = models.filter((model) => `${model.name} ${model.selection?.model ?? ""}`.toLowerCase().includes(wanted));
  return (
    <div className="model-switches" id={id}>
      {models.length >= FILTER_FROM && (
        <label className="library-search">
          <Icon name="search" size={14} />
          <input
            type="text"
            aria-label={`Filter ${name} models`}
            placeholder="Filter models"
            autoComplete="off"
            spellCheck={false}
            value={filter}
            onChange={({ target }) => setFilter(target.value)}
          />
        </label>
      )}
      <ul className="scrolls" aria-label={`${name} models`}>
        {shown.map((model) => (
          <li key={model.key}>
            <span title={model.selection?.model}>
              {model.name}
              {model.rates && <small className="model-rates">${model.rates.input} input · ${model.rates.output} output per 1M tokens (USD)</small>}
            </span>
            <Switch on={!disabled.includes(model.key)} label={model.name} data={{ "data-model-switch": model.key }} onToggle={() => toggleModel(model.key)} />
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p>No matching models</p>}
    </div>
  );
}

function countOf(models: readonly Model[], disabled: readonly string[]) {
  const on = models.filter(({ key }) => !disabled.includes(key)).length;
  if (on < models.length) return `${on} of ${models.length} on`;
  return models.length === 1 ? "1 model" : `${models.length} models`;
}

interface ProviderRowProps {
  readonly provider: string;
  readonly name: string;
  readonly note: ReactNode;
  readonly tone: Tone;
  readonly status: string;
  readonly action?: ReactNode;
  readonly models?: readonly Model[];
  readonly children?: ReactNode;
}

export function ProviderRow({ provider, name, note, tone, status, action, models = [], children }: ProviderRowProps) {
  return (
    <li className="provider" data-provider={provider}>
      <div className="setting-row provider-row">
        <BrandLogo provider={provider} />
        <span>
          <b>{name}</b>
          {note}
        </span>
        <Chip tone={tone}>{status}</Chip>
        {action}
      </div>
      {children}
      <ProviderModels provider={provider} name={name} models={models} />
    </li>
  );
}

export function ProviderModels({ provider, name, models }: { provider: string; name: string; models: readonly Model[] }) {
  const disabled = useDisabledModels();
  const [open, setOpen] = useState(false);
  const count = countOf(models, disabled);
  const id = `models-${provider}`;
  return (
    <>
      {models.length > 0 && (
        <button className="link-button provider-models" aria-expanded={open} aria-controls={id} aria-label={`${name}: ${count}`} onClick={() => setOpen(!open)}>
          {count}
          <Icon name="chevronDown" size={12} />
        </button>
      )}
      {open && models.length > 0 && <ModelSwitches id={id} name={name} models={models} />}
    </>
  );
}

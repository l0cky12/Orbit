import { useState, type KeyboardEvent } from "react";
import { detailOf, type KeyPreset, type VaultCategory, type VaultEntry } from "../../core/vault";
import { StoredCloudTokens } from "../byo-boxes/ByoCloudPage";
import { Icon } from "../Icon";
import { isSimulated } from "./client";
import { openEdit, openNew, openNewKey } from "./entry-dialogs";
import { EntryRow } from "./EntryRow";
import { useVault } from "./state";
import { openBackup, openImport, openRestore } from "./transfer-dialogs";
import "./vault.css";

interface Tab {
  readonly id: VaultCategory;
  readonly label: string;
  readonly add: string;
  readonly empty: string;
}
const TABS: readonly Tab[] = [
  { id: "api_key", label: "API keys", add: "Add key", empty: "No keys yet. Pick a service above, or import a .env file." },
  { id: "login", label: "Logins", add: "Add login", empty: "No logins yet. Add one, or import the CSV export of your password manager." },
  { id: "contact", label: "Contacts", add: "Add contact", empty: "No contacts yet. Add yourself to start." },
  { id: "card", label: "Cards", add: "Add card", empty: "No cards yet. Add one, so your Bots can pay where you ask them to." },
];
const SEARCH_FROM = 8;
const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };

function moveTab(event: KeyboardEvent<HTMLElement>) {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const at = tabs.findIndex((tab) => tab === event.target);
  const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : STEPS[event.key] ? tabs.at((at + (STEPS[event.key] ?? 0)) % tabs.length) : undefined;
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
}

/** A service with a saved key opens that key, because its name is taken. */
const Presets = ({ presets, entries }: { presets: readonly KeyPreset[]; entries: readonly VaultEntry[] }) => (
  <div className="vault-presets" role="group" aria-label="Add a key for a service">
    {presets.map((preset) => {
      const saved = entries.find((entry) => entry.category === "api_key" && entry.title === preset.keyName);
      return (
        <button key={preset.id} className="pill is-quiet" data-preset={preset.id} aria-label={saved ? `Replace the ${preset.label} key` : `Add a ${preset.label} key`} onClick={() => (saved ? openEdit(saved, presets) : openNewKey(presets, preset))}>
          <Icon name={saved ? "check" : "plus"} size={14} />
          {preset.label}
        </button>
      );
    })}
  </div>
);

function EntryList({ tab, entries, presets }: { tab: Tab; entries: readonly VaultEntry[]; presets: readonly KeyPreset[] }) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/);
  const found = entries.filter((entry) => words.every((word) => `${entry.title} ${detailOf(entry)}`.toLowerCase().includes(word)));
  return (
    <>
      {entries.length > SEARCH_FROM && (
        <label className="library-search">
          <Icon name="search" size={16} />
          <input type="search" placeholder={`Search ${tab.label.toLowerCase()}`} aria-label={`Search ${tab.label.toLowerCase()}`} value={query} onChange={({ target }) => setQuery(target.value)} />
        </label>
      )}
      {found.length > 0 ? (
        <div className="setting-card">{found.map((entry) => <EntryRow key={entry.id} entry={entry} presets={presets} />)}</div>
      ) : (
        <p className="vault-empty" role="status">{entries.length > 0 ? "Nothing matches." : tab.empty}</p>
      )}
    </>
  );
}

export function VaultPage() {
  const { overview, trouble } = useVault();
  const [chosen, setChosen] = useState<VaultCategory>("api_key");
  const tab = TABS.find(({ id }) => id === chosen) ?? TABS[0]!;
  const inTab = (category: VaultCategory) => overview?.entries.filter((entry) => entry.category === category) ?? [];
  return (
    <div className="vault">
      <p>
        {isSimulated && "Simulated. Orbit drops the secrets you type here. "}
        Save something once, and your Bots can use it right away. They never see the secret itself.
      </p>
      <div className="vault-tools">
        <button className="pill is-solid" data-action="add-entry" disabled={!overview} onClick={() => openNew(chosen, overview?.presets ?? [])}>
          <Icon name="plus" size={15} />
          {tab.add}
        </button>
        <button className="pill is-quiet" data-action="import-vault" disabled={!overview} onClick={openImport}>Import</button>
        <button className="pill is-quiet" data-action="back-up-vault" disabled={!overview?.entries.length} onClick={openBackup}>Back up</button>
        <button className="pill is-quiet" data-action="restore-vault" disabled={!overview} onClick={openRestore}>Restore</button>
      </div>
      <div className="vault-tabs" role="tablist" aria-label="Vault" onKeyDown={moveTab}>
        {TABS.map(({ id, label }) => (
          <button key={id} role="tab" id={`vault-tab-${id}`} data-vault-tab={id} aria-controls="vault-panel" aria-selected={id === chosen} tabIndex={id === chosen ? 0 : -1} onClick={() => setChosen(id)}>
            {label}
            {overview && <span>{inTab(id).length}</span>}
          </button>
        ))}
      </div>
      {trouble && <p className="vault-trouble" role="alert">{trouble}</p>}
      <div id="vault-panel" role="tabpanel" aria-labelledby={`vault-tab-${chosen}`}>
        {overview && chosen === "api_key" && <Presets presets={overview.presets} entries={overview.entries} />}
        {overview && <EntryList key={chosen} tab={tab} entries={inTab(chosen)} presets={overview.presets} />}
        {chosen === "contact" && <p className="vault-aside">Your Bots can read contacts, so they can fill in forms and bookings.</p>}
        {chosen === "api_key" && (
          <>
            <p className="vault-aside">These keys are for the tools your Bots run. The keys for the models that Orbit chats with are in Providers.</p>
            <StoredCloudTokens />
          </>
        )}
      </div>
    </div>
  );
}

import { useRef, useState, type KeyboardEvent } from "react";
import { isSimulated } from "../../native/bridge";
import { matches, type KeyPreset, type VaultEntry } from "../../core/vault";
import { openMenu } from "../../ui/overlay-state";
import { StoredCloudTokens } from "../byo-boxes/ByoCloudPage";
import { WebsiteLogins } from "../dialogs/site-logins";
import { Icon } from "../Icon";
import { openEdit, openNew, openNewKey } from "./entry-dialogs";
import { EntryRow, entryIcons } from "./EntryRow";
import { useVault } from "./state";
import { openBackup, openImport, openRestore } from "./transfer-dialogs";
import "./vault.css";

const TABS = [
  { id: "all", label: "All", empty: "No items yet. Choose Add item to get started." },
  { id: "login", label: "Logins", empty: "No logins yet." },
  { id: "card", label: "Payments", empty: "No cards yet." },
] as const;

const TYPES = [
  ["login", "Login"],
  ["card", "Card"],
  ["contact", "Contact info"],
  ["api_key", "Environment secret"],
] as const;

function addItem(anchor: HTMLElement, presets: readonly KeyPreset[]) {
  openMenu(anchor, [
    ...TYPES.map(([category, label]) => ({ label, icon: entryIcons[category], run: () => openNew(category, presets) })),
    "-",
    { label: "Import", icon: "page", run: openImport },
  ], { className: "vault-menu", width: 200, side: "end" });
}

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

export function VaultPage() {
  const { overview, trouble } = useVault();
  const [tab, setTab] = useState<(typeof TABS)[number]>(TABS[0]);
  const [query, setQuery] = useState<string | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const inTab = (id: typeof tab.id) => overview?.entries.filter((entry) => id === "all" || entry.category === id) ?? [];
  const entries = inTab(tab.id);
  const found = query ? entries.filter((entry) => matches(entry, query)) : entries;
  const closeSearch = () => {
    setQuery(null);
    searchButton.current?.focus();
  };
  return (
    <div className="vault">
      <div className="vault-toolbar">
        <div className="vault-tabs" role="tablist" aria-label="Vault" onKeyDown={moveTab}>
          {TABS.map((item) => (
            <button key={item.id} role="tab" id={`vault-tab-${item.id}`} data-vault-tab={item.id} aria-controls="vault-panel" aria-selected={item === tab} tabIndex={item === tab ? 0 : -1} onClick={() => setTab(item)}>
              {item.label}{overview && <span> {inTab(item.id).length}</span>}
            </button>
          ))}
        </div>
        <button ref={searchButton} className="vault-search-toggle" aria-label="Search Vault" aria-expanded={query !== null} onClick={() => query === null ? setQuery("") : closeSearch()}>
          <Icon name="search" size={16} />
        </button>
        <button className="pill is-solid" data-action="add-entry" aria-haspopup="menu" disabled={!overview} onClick={({ currentTarget }) => overview && addItem(currentTarget, overview.presets)}>
          Add item <Icon name="chevronDown" size={14} />
        </button>
      </div>
      {query !== null && (
        <div className="vault-search">
          <Icon name="search" size={16} />
          <input autoFocus type="search" placeholder="Search Vault" aria-label="Search Vault" value={query} onChange={({ target }) => setQuery(target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              closeSearch();
            }} />
          <button aria-label="Close search" onClick={closeSearch}><Icon name="close" size={16} /></button>
        </div>
      )}
      {trouble && <p className="vault-trouble" role="alert">{trouble}</p>}
      <div id="vault-panel" role="tabpanel" aria-labelledby={`vault-tab-${tab.id}`}>
        {overview && (found.length ? (
          <div className="vault-list">
            {found.map((entry) => <EntryRow key={entry.id} entry={entry} presets={overview.presets} />)}
          </div>
        ) : <p className="vault-empty" role="status">{entries.length ? "Nothing matches." : tab.empty}</p>)}
      </div>
      <details className="vault-tools">
        <summary>Vault tools</summary>
        <div className="vault-transfers">
          <button className="pill is-quiet" data-action="back-up-vault" disabled={!overview?.entries.length} onClick={openBackup}>Back up</button>
          <button className="pill is-quiet" data-action="restore-vault" disabled={!overview} onClick={openRestore}>Restore</button>
        </div>
        <h3>Service keys</h3>
        {overview && <Presets presets={overview.presets} entries={overview.entries} />}
        <p className="vault-aside">Your Bots use these keys for tools. Manage model keys in Providers.</p>
        <StoredCloudTokens />
        <WebsiteLogins />
      </details>
      {isSimulated && <p>Simulated. Skydocked discards any secrets you enter here.</p>}
    </div>
  );
}

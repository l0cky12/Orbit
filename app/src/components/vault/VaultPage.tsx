import { useRef, useState } from "react";
import { useHomeCapabilities } from "../../ui/home-capabilities";
import { useStore } from "../../lib/store";
import { access } from "./home";
import { HomeUnlock } from "./HomeUnlock";
import { isSimulated } from "../../native/bridge";
import { matches, type KeyPreset, type VaultEntry, type VaultOverview } from "../../core/vault";
import { openMenu, toast } from "../../ui/overlay-state";
import { StoredCloudTokens } from "../byo-boxes/ByoCloudPage";
import { WebsiteLogins } from "../dialogs/site-logins";
import { moveTab } from "../move-tab";
import { Icon } from "../Icon";
import { openEdit, openNew, openNewKey } from "./entry-dialogs";
import { EntryRow, entryIcons } from "./EntryRow";
import { change, readable, useVault, vault } from "./state";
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
  const support = useHomeCapabilities();
  const session = useStore(access, (state) => state.session);
  if (support.kind === "loading") return <p role="status">Checking Home Vault…</p>;
  if (support.kind === "unavailable") return <p role="alert">{support.message}</p>;
  if (support.kind === "home") {
    if (!support.vault) return <p>Update your Home server to use Vault.</p>;
    if (!session) return <HomeUnlock />;
  }
  return <Items home={support.kind === "home"} />;
}

function Items({ home }: { home: boolean }) {
  const { overview, trouble } = useVault();
  const [busy, setBusy] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  const locked = !home && overview?.locked === true;
  const toggle = async () => {
    if (busy) return;
    setLockError(null);
    setBusy(true);
    try {
      await change(vault.setLocked(!locked));
    } catch (error) {
      setLockError(readable(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vault">
      {home ? (
        <div className="vault-toolbar">
          <span className="vault-aside">Home Vault locks after 15 minutes. Bots have no access.</span>
          <button className="pill is-quiet" onClick={() => void vault.setLocked(true).catch(() => toast("Locked on this device. Home could not confirm the lock. The session expires after 15 minutes."))}>Lock Vault</button>
        </div>
      ) : (
        <div className="vault-lock">
          <span role="status">{locked ? "Vault and Website Logins are locked on this device." : "Stored on this device"}</span>
          <button className="pill is-quiet" data-action="toggle-vault-lock" disabled={!overview} aria-disabled={busy} onClick={toggle}>
            {locked ? "Unlock Vault" : "Lock Vault"}
          </button>
        </div>
      )}
      {(lockError || trouble) && <p className="vault-trouble" role="alert">{lockError || trouble}</p>}
      {locked && <p className="vault-aside">Anyone using this app can unlock it with access to your device’s credential store. Existing sign-ins stay active.</p>}
      {overview && !locked && <VaultItems overview={overview} home={home} />}
      {isSimulated && <p>Simulated. Skydocked discards any secrets you enter here.</p>}
    </div>
  );
}

function VaultItems({ overview, home }: { overview: VaultOverview; home: boolean }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>(TABS[0]);
  const [query, setQuery] = useState<string | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const inTab = (id: typeof tab.id) => overview.entries.filter((entry) => id === "all" || entry.category === id);
  const entries = inTab(tab.id);
  const found = query ? entries.filter((entry) => matches(entry, query)) : entries;
  const closeSearch = () => {
    setQuery(null);
    searchButton.current?.focus();
  };
  return (
    <>
      <div className="vault-toolbar">
        <div className="vault-tabs" role="tablist" aria-label="Vault" onKeyDown={moveTab}>
          {TABS.map((item) => (
            <button key={item.id} role="tab" id={`vault-tab-${item.id}`} data-vault-tab={item.id} aria-controls="vault-panel" aria-selected={item === tab} tabIndex={item === tab ? 0 : -1} onClick={() => setTab(item)}>
              {item.label}<span> {inTab(item.id).length}</span>
            </button>
          ))}
        </div>
        <button ref={searchButton} className="vault-search-toggle" aria-label="Search Vault" aria-expanded={query !== null} onClick={() => query === null ? setQuery("") : closeSearch()}>
          <Icon name="search" size={16} />
        </button>
        <button className="pill is-solid" data-action="add-entry" aria-haspopup="menu" onClick={({ currentTarget }) => addItem(currentTarget, overview.presets)}>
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
      <div id="vault-panel" role="tabpanel" aria-labelledby={`vault-tab-${tab.id}`}>
        {found.length ? (
          <div className="vault-list">
            {found.map((entry) => <EntryRow key={entry.id} entry={entry} presets={overview.presets} />)}
          </div>
        ) : <p className="vault-empty" role="status">{entries.length ? "Nothing matches." : tab.empty}</p>}
      </div>
      <details className="vault-tools">
        <summary>Vault tools</summary>
        <div className="vault-transfers">
          <button className="pill is-quiet" data-action="back-up-vault" disabled={!overview.entries.length} onClick={openBackup}>Back up</button>
          <button className="pill is-quiet" data-action="restore-vault" onClick={openRestore}>Restore</button>
        </div>
        <h3>Service keys</h3>
        <Presets presets={overview.presets} entries={overview.entries} />
        {!home && <>
          <p className="vault-aside">Test supported keys here. Manage model keys in Providers.</p>
          <StoredCloudTokens />
          <WebsiteLogins />
        </>}
      </details>
    </>
  );
}

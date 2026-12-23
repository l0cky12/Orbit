import { useEffect, useRef, useState } from "react";
import { openDialog } from "../../ui/overlay-state";
import { core, useWorld } from "../../ui/session";
import { Icon } from "../Icon";

function Apps() {
  const apps = useWorld((world) => world.apps);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const needle = query.trim().toLowerCase();
  const rows = apps.map((app) => ({ ...app, search: `${app.name} ${app.note}`.toLowerCase() }));
  return (
    <>
      <label className="library-search">
        <Icon name="search" size={16} />
        <input ref={input} placeholder="Search apps" aria-label="Search apps" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <ul className="apps-grid">
        {rows.map(({ name, icon, note, on, search }) => (
          <li key={name} data-name={search} hidden={!search.includes(needle)}>
            <span className="app-tile">
              <Icon name={icon} size={20} />
            </span>
            <span>
              <b>{name}</b>
              <small>{note}</small>
            </span>
            <button className={on ? "pill is-quiet" : "pill is-solid"} data-app={name} onClick={() => core.setApp({ name, on: !on })}>
              {on ? "Connected" : "Connect"}
            </button>
          </li>
        ))}
      </ul>
      <p className="apps-none" hidden={rows.some(({ search }) => search.includes(needle))}>
        No apps match that search.
      </p>
      <p className="fine">These apps are placeholders. Connecting one changes this page only.</p>
    </>
  );
}

export const openApps = () => openDialog({ className: "dialog-wide dialog-apps", title: "Connect apps", body: <Apps /> });

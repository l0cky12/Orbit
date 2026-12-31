import { useEffect, useState } from "react";
import { cx } from "../../lib/cx";
import { useStore } from "../../lib/store";
import { closeMenus, openMenu } from "../../ui/overlay-state";
import { connectApps } from "../dialogs/apps";
import { createAppAccess, type AppAccess, type AppRow } from "./app-access";
import { IconTile, MenuBody, MenuSearch, SEARCH_FROM, Setting } from "./Setting";

const IN_PICTURE = 4;

function countOf(apps: readonly AppRow[] | "checking" | "unavailable") {
  if (apps === "checking") return "Checking…";
  if (apps === "unavailable") return "Unavailable";
  if (!apps.length) return "None yet";
  const allowed = apps.filter(({ blocked }) => !blocked).length;
  return allowed === apps.length ? `${allowed} allowed` : `${allowed} of ${apps.length} allowed`;
}

const stateOf = ({ blocked, isAvailable, account }: AppRow) => (blocked ? "Blocked" : !isAvailable ? "Unavailable" : account || "Allowed");

function AppsMenu({ access }: { access: AppAccess }) {
  const apps = useStore(access, (state) => state.apps);
  const [query, setQuery] = useState("");
  const connect = () => {
    closeMenus({ restoreFocus: true });
    connectApps(access.refresh);
  };
  const listed = typeof apps === "string" ? [] : apps;
  const shown = listed.filter(({ label, account }) => `${label} ${account}`.toLowerCase().includes(query.trim().toLowerCase()));
  const searches = listed.length >= SEARCH_FROM;
  return (
    <MenuBody>
      <header><h3>Apps</h3>{listed.length > 0 && <span>{countOf(apps)}</span>}</header>
      {searches && <MenuSearch label="Find an app" value={query} onChange={setQuery} />}
      {apps === "unavailable" && <p>Skydocked can’t check app access right now. It needs an updated agentd.</p>}
      {apps === "checking" && <p role="status">Checking your apps…</p>}
      {typeof apps !== "string" && !apps.length && <p>No apps connected yet.</p>}
      {listed.length > 0 && (
        <div className={cx("bot-menu-list", searches && "is-long")}>
          {shown.map((app) => (
            <button type="button" className="bot-choice" role="switch" data-stop data-app={app.name} aria-checked={!app.blocked} onClick={() => access.toggle(app.name)} key={app.name}>
              {app.tile}
              <span><b>{app.label}</b><small className={cx(!app.blocked && !app.isAvailable && "is-trouble")}>{stateOf(app)}</small></span>
              <i className="bot-switch" />
            </button>
          ))}
          {!shown.length && <p>No apps match</p>}
        </div>
      )}
      <button type="button" className="bot-choice" data-stop data-action="connect-apps" onClick={connect}>
        <IconTile name="plus" /><span><b>Connect an app</b></span>
      </button>
      {listed.length > 0 && <p className="bot-menu-note">Applies in chats and routines. Settings → Permissions still applies.</p>}
    </MenuBody>
  );
}

const Folder = ({ apps }: { apps: readonly AppRow[] }) => {
  const first = [...apps].sort((a, b) => Number(a.blocked) - Number(b.blocked)).slice(0, IN_PICTURE);
  return first.length
    ? <i className="bot-tile bot-folder">{first.map(({ name, tile, blocked }) => <span className={cx(blocked && "is-off")} key={name}>{tile}</span>)}</i>
    : <IconTile name="apps" />;
};

export function AppsSetting({ botId, onSaved }: { botId: string; onSaved: () => void }) {
  const [access] = useState(() => createAppAccess(botId, onSaved));
  const apps = useStore(access, (state) => state.apps);
  useEffect(() => access.refresh(), [access]);
  return (
    <Setting
      name="apps" label="Apps" value={countOf(apps)} picture={<Folder apps={typeof apps === "string" ? [] : apps} />} opens="dialog"
      onOpen={(anchor) => openMenu(anchor, [{ body: <AppsMenu access={access} /> }], { width: 372, className: "bot-menu-frame", dialogLabel: "Apps" })}
    />
  );
}

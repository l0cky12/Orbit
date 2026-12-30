import { useEffect, useState } from "react";
import { agentdCall } from "../../native/agentd-call";
import { isSimulated, isNative, shell, type PermissionSettings } from "../../native/bridge";
import { client } from "../connectors/client";
import { google } from "../connectors/google/client";
import { slack } from "../connectors/slack/client";
import { connectApps } from "./apps";
import { Switch } from "../Switch";

const permissions = agentdCall("/v1/permissions");
type Row = { name: string; label: string; account: string; blocked: boolean };

async function rows(botId: string): Promise<Row[]> {
  const [settings, apps, services, teams] = await Promise.all([
    isNative ? shell.getPermissions() : permissions<PermissionSettings>("GET", ""),
    client.overview(), google.overview(), slack.overview(),
  ]);
  if (!settings.botBlocks) throw new Error("Update agentd to manage connected apps.");
  const denied = settings.botBlocks[botId] ?? [];
  const result = new Map<string, Row>();
  const add = (name: string, label: string, account: string) =>
    result.set(name, { name, label, account, blocked: denied.includes(name) });
  for (const { name, server, status } of apps.connectors) {
    const auth = server.type === "http" ? server.auth : undefined;
    const account = server.type === "tailnet" ? server.accounts[0]?.login
      : auth?.type === "oauth" ? auth.account : undefined;
    add(name, name, status !== "connected" ? "Unavailable" : account ? "Default account · " + account
      : auth?.type === "none" ? "No sign-in" : "Account name unavailable");
  }
  for (const { id, label, accounts } of services.services) {
    const account = accounts[0];
    if (account) add("orbit-" + id, label, "Default account · " + account.email + (account.problem ? " (unavailable)" : ""));
  }
  if (teams.workspaces.length) add("orbit-slack", "Slack", teams.workspaces.map(w => w.name).join(", "));
  for (const name of denied) if (!result.has(name)) add(name, name, "Unavailable");
  return [...result.values()];
}

export async function saveBlocks(botId: string, blocked: Record<string, boolean>) {
  if (!Object.keys(blocked).length) return;
  const change = { botId, blocked };
  const saved = isNative ? await shell.setPermissions(change) : await permissions<PermissionSettings>("PUT", "", change);
  if (!saved.botBlocks || Object.entries(blocked).some(([name, deny]) => (saved.botBlocks?.[botId] ?? []).includes(name) !== deny)) {
    throw new Error("Could not verify app access. Reopen Manage and try again.");
  }
}

export function BotApps({ botId, changes, change }: {
  botId: string;
  changes: Record<string, boolean>;
  change: (next: Record<string, boolean>) => void;
}) {
  const [apps, setApps] = useState<Row[] | null>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (isSimulated) return;
    let active = true;
    void rows(botId).catch(() => null).then(result => {
      if (active) setApps(result);
    });
    return () => { active = false; };
  }, [botId, revision]);
  return <>
    <div className="bot-heading">Bot’s connectors<button type="button" onClick={() => connectApps(() => refresh(n => n + 1))}>Connect apps</button></div>
    <div className="bot-blocks">
      <span>Block connected apps</span>
      <p className="fine">Blocks apply to every account in chats, workers and routines. Settings → Permissions still applies.</p>
      {isSimulated || apps === null ? <p className="fine">App access unavailable. Connect to an updated agentd to check access.</p>
        : !apps ? <p className="fine">Checking connections…</p>
        : !apps.length ? <p className="fine">No apps connected in Marketplace.</p>
        : <ul className="app-switches">{apps.map(({ name, label, account, blocked }) => {
          const on = Object.hasOwn(changes, name) ? changes[name]! : blocked;
          return <li key={name}>
            <span><b>{label}</b><small>{account}</small></span>
            <Switch type="button" label={"Block " + label} on={on} onToggle={() => change({ ...changes, [name]: !on })} />
          </li>;
        })}</ul>}
    </div>
  </>;
}

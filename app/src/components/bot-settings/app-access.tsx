import type { ReactNode } from "react";
import { createStore } from "../../lib/store";
import { agentdCall } from "../../native/agentd-call";
import { isNative, isSimulated, shell, troubleOf, type PermissionSettings } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import slackLogo from "../../assets/slack/slack.svg?raw";
import { Tile } from "../connectors/ConnectorDetail";
import { client } from "../connectors/client";
import { google } from "../connectors/google/client";
import { GoogleTile } from "../connectors/google/GoogleSection";
import { slack } from "../connectors/slack/client";
import { titleOf } from "../connectors/words";

const permissions = agentdCall("/v1/permissions");

export interface AppRow {
  readonly name: string;
  readonly label: string;
  readonly tile: ReactNode;
  readonly account: string;
  readonly isAvailable: boolean;
  readonly blocked: boolean;
}

const andMore = (names: readonly string[]) => (names.length > 1 ? `${names[0]} and ${names.length - 1} more` : names[0] ?? "");

async function readApps(botId: string): Promise<AppRow[]> {
  const [settings, apps, services, teams] = await Promise.all([
    isNative ? shell.getPermissions() : permissions<PermissionSettings>("GET", ""),
    client.overview(), google.overview(), slack.overview(),
  ]);
  if (!settings.botBlocks) throw new Error("Update agentd to manage connected apps.");
  const denied = settings.botBlocks[botId] ?? [];
  const rows = new Map<string, AppRow>();
  const add = (row: Omit<AppRow, "blocked">) => rows.set(row.name, { ...row, blocked: denied.includes(row.name) });
  const titles = apps.connectors.map((connector) => titleOf(connector, apps.presets ?? []));
  for (const [index, { name, preset, server, status }] of apps.connectors.entries()) {
    const title = titles[index]!;
    const auth = server.type === "http" ? server.auth : undefined;
    const account = server.type === "tailnet" ? server.accounts[0]?.login : auth?.type === "oauth" ? auth.account : undefined;
    add({
      name, label: titles.filter((each) => each === title).length > 1 ? `${title} (${name})` : title,
      tile: <Tile preset={preset} name={name} />, account: account ?? "", isAvailable: status === "connected",
    });
  }
  for (const { id, label, accounts } of services.services) {
    if (!accounts.length) continue;
    add({ name: `orbit-${id}`, label, tile: <GoogleTile id={id} />, account: andMore(accounts.map(({ email }) => email)), isAvailable: !accounts[0]?.problem });
  }
  if (teams.workspaces.length) add({
    name: "orbit-slack", label: "Slack", account: andMore(teams.workspaces.map(({ name }) => name)), isAvailable: true,
    tile: <i className="app-tile slack-logo" dangerouslySetInnerHTML={{ __html: slackLogo }} />,
  });
  for (const name of denied) if (!rows.has(name)) add({ name, label: name, tile: <Tile preset={null} />, account: "", isAvailable: false });
  return [...rows.values()];
}

async function saveBlock(botId: string, name: string, deny: boolean) {
  const change = { botId, blocked: { [name]: deny } };
  const saved = isNative ? await shell.setPermissions(change) : await permissions<PermissionSettings>("PUT", "", change);
  if (!saved.botBlocks || (saved.botBlocks[botId] ?? []).includes(name) !== deny) throw new Error("Could not change app access. Try again.");
}

type Access = { readonly apps: readonly AppRow[] | "checking" | "unavailable" };

/** Changes and looks at agentd take turns. A look keeps the changes that still wait for theirs. */
export function createAppAccess(botId: string, onSaved: () => void) {
  const store = createStore<Access>({ apps: isSimulated ? "unavailable" : "checking" });
  const wanted = new Map<string, { readonly blocked: boolean }>();
  let turn = Promise.resolve();
  const next = (work: () => Promise<void>) => (turn = turn.then(work));
  const show = (apps: readonly AppRow[]) => store.set({ apps: apps.map((app) => ({ ...app, ...wanted.get(app.name) })) });
  const look = async () => {
    try {
      show(await readApps(botId));
    } catch {
      // A list that was read before stays, so a short outage does not empty the open menu.
      if (typeof store.get().apps === "string") store.set({ apps: "unavailable" });
    }
  };
  return {
    ...store,
    refresh: () => void (!isSimulated && next(look)),
    toggle(name: string) {
      const { apps } = store.get();
      if (typeof apps === "string") return;
      const before = !!apps.find((app) => app.name === name)?.blocked;
      const wish = { blocked: !before };
      wanted.set(name, wish);
      show(apps);
      void next(async () => {
        const trouble = await saveBlock(botId, name, wish.blocked).then(() => null, troubleOf);
        if (wanted.get(name) === wish) wanted.delete(name);
        if (trouble === null) return onSaved();
        toast(trouble);
        const shown = store.get().apps;
        if (typeof shown !== "string") show(shown.map((app) => (app.name === name ? { ...app, blocked: before } : app)));
        await look();
      });
    },
  };
}
export type AppAccess = ReturnType<typeof createAppAccess>;

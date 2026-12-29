import type { Connector } from "../../core/connectors/types";
import { Icon } from "../Icon";
import { Row, Section } from "../dialogs/setting-rows";
import { AppDetail, openAppDetail, type OpenAppDetail } from "./AppDetail";
import { openConnector } from "./ConnectorDialog";
import { openCustom, openPreset } from "./ConnectorForm";
import { GoogleTile } from "./google/GoogleSection";
import { UninstallApp } from "./UninstallApp";
import { change, useOverview } from "./state";
import { LEGACY_WORKSPACE, noteOf, titleOf } from "./words";

const logos = import.meta.glob<string>("../../assets/marketplace/*.{svg,png}", {
  eager: true, import: "default",
});

export function Tile({ preset, name }: { preset: string | null; name?: string }) {
  if (preset === LEGACY_WORKSPACE) {
    const service = name?.replace(/^google-/, "");
    if (service === "gmail" || service === "drive" || service === "calendar") return <GoogleTile id={service} />;
  }
  const path = `../../assets/marketplace/${preset}`;
  const logo = logos[`${path}.svg`] ?? logos[`${path}.png`];
  return logo
    ? <i className="app-tile brand-tile"><img src={logo} alt="" /></i>
    : <i className="app-tile"><Icon name="terminal" size={19} /></i>;
}

export const OWN_SERVER = { label: "Your own server", note: "Any MCP server, on this computer or at a web address" };

export const openServerDetail = (open: OpenAppDetail = openAppDetail) => open(OWN_SERVER.label,
  <AppDetail {...OWN_SERVER} lead={<Tile preset={null} />}
    action={<button className="pill is-solid" onClick={openCustom}>Add server</button>}>
    <Section title="Connection types">
      <Row label="Local command" note="Start an MCP server on this computer with a command and arguments.">{null}</Row>
      <Row label="Web address" note="Connect to an MCP server over HTTP and choose how to sign in.">{null}</Row>
    </Section>
  </AppDetail>,
);

const capabilities = new Map<string, [string, string][]>([
  ["github", [
    ["Repositories", "Browse code and files in repositories your account can access."],
    ["Issues", "Find issues and read the discussions around them."],
    ["Pull requests", "Review proposed changes and follow review comments."],
  ]],
  ["vercel", [
    ["Teams and projects", "Browse projects in the teams you authorize."],
    ["Deployments", "Check deployment status and read build logs. Vercel tools can also deploy projects."],
  ]],
  ["tailscale", [
    ["Devices", "List devices on your tailnets and look up their names."],
    ["Connectivity", "Check whether Skydocked can reach a device."],
  ]],
]);

export function ConnectorDetail({ presetId, name }: { presetId: string | null; name?: string }) {
  const overview = useOverview();
  const { presets = [], connectors = [], redirectUrl } = overview ?? {};
  const preset = presets.find(item => item.id === presetId);
  const matchesApp = (item: Connector) => {
    if (presetId === LEGACY_WORKSPACE && name) return item.name === name;
    return presetId === null ? item.preset === null && item.name === name : item.preset === presetId;
  };
  const matches = connectors.filter(matchesApp);
  const current = matches.find(item => item.name === name) ?? matches[0];
  if (!overview) return <p className="app-detail" role="status">Loading app…</p>;
  if (current && (name || presetId !== LEGACY_WORKSPACE)) {
    const label = presetId === LEGACY_WORKSPACE ? titleOf(current, presets) : preset?.label ?? titleOf(current, presets);
    const uninstall = () => change(async (client) => {
      const latest = await client.overview();
      for (const connector of latest.connectors.filter(matchesApp)) await client.remove(connector.name);
    });
    return (
      <AppDetail preset={preset} label={label} lead={<Tile preset={presetId} name={current.name} />} note={preset?.description ?? "Custom MCP server"}
        action={presetId === LEGACY_WORKSPACE
          ? <button className="pill is-solid" onClick={() => openConnector(current.name)}>Manage</button>
          : (
            <UninstallApp label={label} submit={uninstall}>
              {presetId === null
                ? "Skydocked removes this server’s connection and saved credentials from this computer. Bots here lose access to its tools."
                : `Skydocked removes every local ${label} connection and its saved credentials. Bots on this computer lose access to its tools.`}
              {preset?.githubApp && " The GitHub App stays installed on GitHub."}
              {presetId === "tailscale" && " Skydocked starts signing its devices out of the connected tailnets."}
            </UninstallApp>
          )}>
        <Section title="Connection">
          {matches.map(connector => (
            <Row key={connector.name} label={connector.name} note={noteOf(connector)}>
              {presetId !== LEGACY_WORKSPACE && <button className="pill is-quiet" onClick={() => openConnector(connector.name)}>Manage</button>}
            </Row>
          ))}
        </Section>
      </AppDetail>
    );
  }
  if (presetId === LEGACY_WORKSPACE) return <p className="app-detail" role="status">This app is no longer available.</p>;
  if (!preset) return (
    <AppDetail label={name ?? OWN_SERVER.label} note={OWN_SERVER.note} lead={<Tile preset={null} />}
      action={<button className="pill is-solid" onClick={openCustom}>Connect</button>}>{null}</AppDetail>
  );
  const features = capabilities.get(preset.id);
  return (
    <AppDetail preset={preset} label={preset.label} lead={<Tile preset={preset.id} />} note={preset.description}
      action={<button className="pill is-solid" onClick={() => openPreset(preset)}>
        {preset.githubApp ? "Sign in with GitHub" : "Connect"}
      </button>}>
      {features && (
        <Section title="Capabilities">
          {features.map(([title, note]) => <Row key={title} label={title} note={note}>{null}</Row>)}
        </Section>
      )}
      <Section title="Setup">
        <Row label={preset.fields.length ? "Connection details" : "Sign in"}
          note={preset.setup}>{null}</Row>
        {redirectUrl && preset.fields.some(field => field.name === "clientId") && (
          <Row label="Redirect address" source={redirectUrl}>{null}</Row>
        )}
        {preset.cli && <Row label="Command-line sign-in" note={preset.cli.command}>{null}</Row>}
      </Section>
    </AppDetail>
  );
}

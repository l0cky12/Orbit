import type { Connector, Preset } from "../../core/connectors/types";
import { Icon } from "../Icon";
import { Row, Section } from "../dialogs/setting-rows";
import { AppDetail, openAppDetail } from "./AppDetail";
import { openConnector } from "./ConnectorDialog";
import { openCustom, openPreset } from "./ConnectorForm";
import { useOverview } from "./state";
import { iconOf, noteOf, titleOf } from "./words";

export const Tile = ({ preset }: { preset: string | null }) => (
  <i className="app-tile"><Icon name={iconOf(preset)} size={19} /></i>
);

export const OWN_SERVER = { label: "Your own server", note: "Any MCP server, on this computer or at a web address" };

export const openServerDetail = () => openAppDetail(OWN_SERVER.label,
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
    ["Teams and projects", "Browse projects in the teams your account can access."],
    ["Deployments", "Check deployment status and read build logs."],
  ]],
  ["tailscale", [
    ["Devices", "List devices on your tailnets and look up their names."],
    ["Connectivity", "Check whether Skydocked can reach a device."],
  ]],
  ["google-workspace", [
    ["Gmail", "Work with messages and drafts."],
    ["Drive", "Find files and inspect their details."],
    ["Calendar", "View and manage events."],
  ]],
]);

function ConnectedDetail({ connector, preset, label }: { connector: Connector; preset: Preset | undefined; label: string }) {
  const { name, tools } = connector;
  return (
    <AppDetail label={label} lead={<Tile preset={connector.preset} />} note={preset?.description ?? "Custom MCP server"}
      action={<button className="pill is-solid" onClick={() => openConnector(name)}>Manage</button>}>
      <Section title="Connection">
        <Row label={name} note={noteOf(connector)}>{null}</Row>
      </Section>
      {tools.length > 0 && (
        <Section title={`Tools (${tools.length})`}>
          {tools.map(tool => <Row key={tool.name} label={tool.name} note={tool.description}>{null}</Row>)}
        </Section>
      )}
    </AppDetail>
  );
}

function ConnectorDetail({ presetId, name }: { presetId: string | null; name?: string }) {
  const { presets = [], connectors = [], redirectUrl } = useOverview() ?? {};
  const preset = presets.find(item => item.id === presetId);
  const matches = connectors.filter(item => name ? item.name === name : item.preset === presetId);
  const current = matches[0];
  if (current && (name || presetId !== "google-workspace")) {
    return <ConnectedDetail connector={current} preset={preset} label={titleOf(current, presets)} />;
  }
  if (name || !preset) return <p className="app-detail" role="status">This app is no longer available.</p>;
  const features = capabilities.get(preset.id);
  return (
    <AppDetail label={preset.label} lead={<Tile preset={preset.id} />} note={preset.description}
      action={<button className="pill is-solid" onClick={() => openPreset(preset)}>
        {current ? "Set up again" : preset.githubApp ? "Sign in with GitHub" : "Connect"}
      </button>}>
      {matches.length > 0 && (
        <Section title="Connections">
          {matches.map(item => (
            <Row key={item.name} label={titleOf(item, presets)} note={noteOf(item)}>
              <button className="pill is-quiet" onClick={() => openConnector(item.name)}>Manage</button>
            </Row>
          ))}
        </Section>
      )}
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

export const openPresetDetail = (preset: Preset) =>
  openAppDetail(preset.label, <ConnectorDetail presetId={preset.id} />);

export const openConnectedDetail = (connector: Connector, presets: readonly Preset[]) =>
  openAppDetail(titleOf(connector, presets), <ConnectorDetail presetId={connector.preset} name={connector.name} />);

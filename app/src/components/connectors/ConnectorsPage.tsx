import { Icon } from "../Icon";
import { Row, Section } from "../dialogs/setting-rows";
import { Switch } from "../Switch";
import "./connectors.css";
import { client, isSimulated, type Connector, type Preset } from "./client";
import { openConnector } from "./ConnectorDialog";
import { openCustom, openPreset } from "./ConnectorForm";
import { changeOrTell, useOverview, usePolling, useTrouble } from "./state";
import { iconOf, statusOf, titleOf } from "./words";

const Tile = ({ preset }: { preset: string | null }) => (
  <i className="app-tile">
    <Icon name={iconOf(preset)} size={19} />
  </i>
);

function ConnectorRow({ connector, presets }: { connector: Connector; presets: readonly Preset[] }) {
  const { name, preset, enabled } = connector;
  return (
    <Row label={titleOf(connector, presets)} note={statusOf(connector)} lead={<Tile preset={preset} />}>
      <button className="pill is-quiet" data-connector={name} aria-label={`Manage ${name}`} onClick={() => openConnector(name)}>
        Manage
      </button>
      <Switch large on={enabled} label={`Use ${name}`} data={{ "data-enable": name }} onToggle={() => changeOrTell((connected) => connected.update(name, { enabled: !enabled }))} />
    </Row>
  );
}

function PresetRow({ preset, connected }: { preset: Preset; connected: boolean }) {
  return (
    <Row label={preset.label} note={preset.description} lead={<Tile preset={preset.id} />}>
      <button className="pill is-quiet" data-preset={preset.id} aria-label={`Connect ${preset.label}`} onClick={() => openPreset(preset)}>
        {connected ? "Set up again" : "Connect"}
      </button>
    </Row>
  );
}

function Connectors() {
  usePolling();
  const overview = useOverview();
  const trouble = useTrouble();
  const { presets = [], connectors = [] } = overview ?? {};
  return (
    <>
      {isSimulated && <p className="connector-note">Simulated. Nothing connects here, and the keys you type are dropped.</p>}
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
      {connectors.length > 0 && (
        <Section title="Your connectors">
          {connectors.map((connector) => (
            <ConnectorRow key={connector.name} connector={connector} presets={presets} />
          ))}
        </Section>
      )}
      <Section title="Add a connector">
        {presets.map((preset) => (
          <PresetRow key={preset.id} preset={preset} connected={connectors.some((connector) => connector.preset === preset.id)} />
        ))}
        <Row label="Your own server" note="Any MCP server, on this computer or at a web address" lead={<Tile preset={null} />}>
          <button className="pill is-quiet" data-preset="custom" aria-label="Add your own server" onClick={openCustom}>
            Add
          </button>
        </Row>
      </Section>
    </>
  );
}

export const ConnectorsPage = () =>
  client ? (
    <Connectors />
  ) : (
    <Section>
      <Row label="Not available in this window yet" note="The desktop app cannot manage connectors yet. agentd already can, through /v1/connectors.">
        {null}
      </Row>
    </Section>
  );

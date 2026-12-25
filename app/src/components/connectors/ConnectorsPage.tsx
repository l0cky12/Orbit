import type { Connector, Preset } from "../../core/connectors/types";
import { Icon } from "../Icon";
import { Row, Section } from "../dialogs/setting-rows";
import "./connectors.css";
import { isSimulated } from "./client";
import { openConnector } from "./ConnectorDialog";
import { EnableSwitch } from "./EnableSwitch";
import { openCustom, openPreset } from "./ConnectorForm";
import { GoogleSection } from "./google/GoogleSection";
import { HealthBadge, ReconnectButton } from "./Health";
import { useOverview, usePolling, useTrouble } from "./state";
import { iconOf, noteOf, TAILNET, titleOf } from "./words";

const Tile = ({ preset }: { preset: string | null }) => (
  <i className="app-tile">
    <Icon name={iconOf(preset)} size={19} />
  </i>
);

function ConnectorRow({ connector, presets }: { connector: Connector; presets: readonly Preset[] }) {
  const { name, preset, status } = connector;
  return (
    <Row label={titleOf(connector, presets)} note={noteOf(connector)} lead={<Tile preset={preset} />}>
      <HealthBadge connector={connector} />
      {status === "error" && <ReconnectButton name={name} />}
      <button className="pill is-quiet" data-connector={name} aria-label={`Manage ${name}`} onClick={() => openConnector(name)}>
        Manage
      </button>
      <EnableSwitch connector={connector} />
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

export function ConnectorsPage() {
  usePolling();
  const overview = useOverview();
  const trouble = useTrouble();
  const { presets = [], connectors = [] } = overview ?? {};
  const isConnected = ({ id }: Preset) => connectors.some(({ preset }) => preset === id);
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
      <GoogleSection />
      <Section title="Add a connector">
        {presets
          .filter((preset) => preset.id !== TAILNET || !isConnected(preset))
          .map((preset) => (
            <PresetRow key={preset.id} preset={preset} connected={isConnected(preset)} />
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

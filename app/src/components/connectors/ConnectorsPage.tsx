import { useEffect, useRef, useState } from "react";
import type { Connector, Preset } from "../../core/connectors/types";
import { Icon } from "../Icon";
import { Row, Section } from "../dialogs/setting-rows";
import "./connectors.css";
import { isSimulated } from "./client";
import { openConnector } from "./ConnectorDialog";
import { EnableSwitch } from "./EnableSwitch";
import { openCustom, openPreset } from "./ConnectorForm";
import { GoogleServices, GoogleTrouble } from "./google/GoogleSection";
import { useGoogle } from "./google/state";
import { HealthBadge, ReconnectButton } from "./Health";
import { SlackSection } from "./slack/SlackSection";
import { useSlack } from "./slack/state";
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

const OWN_SERVER = { label: "Your own server", note: "Any MCP server, on this computer or at a web address" };

export function ConnectorsPage() {
  usePolling();
  const overview = useOverview();
  const trouble = useTrouble();
  const google = useGoogle();
  const slack = useSlack();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const needle = query.trim().toLowerCase();
  const hit = (...texts: readonly string[]) => texts.join(" ").toLowerCase().includes(needle);
  const { presets = [], connectors = [] } = overview ?? {};
  const shownConnectors = connectors.filter((connector) =>
    hit(connector.name, titleOf(connector, presets), presets.find(({ id }) => id === connector.preset)?.label ?? ""),
  );
  const { services = [], login = null } = google.overview ?? {};
  const signingIn = login?.state === "pending" ? login.service : null;
  const shownServices = services.filter(
    ({ id, label, description, accounts }) => id === signingIn || hit("Google", label, description, ...accounts.map(({ email }) => email)),
  );
  const shownPresets = presets.filter(({ label, description }) => hit(label, description)).filter(({ id }) => id !== TAILNET || !connectors.some(({ preset }) => preset === id));
  const showsSlack = hit("Slack", ...(slack.overview?.workspaces ?? []).flatMap(({ name, host }) => [name, host]));
  const showsOwnServer = hit(OWN_SERVER.label, OWN_SERVER.note);
  const hasLoaded = overview !== null && google.overview !== null && slack.overview !== null;
  const canAdd = shownPresets.length > 0 || showsOwnServer;
  return (
    <>
      <label className="library-search">
        <Icon name="search" size={16} />
        <input ref={input} placeholder="Search apps" aria-label="Search apps" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="settings-page scrolls">
        {isSimulated && <p className="connector-note">Simulated. Nothing connects here, and the keys you type are dropped.</p>}
        {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
        {shownConnectors.length > 0 && (
          <Section title="Your connectors">
            {shownConnectors.map((connector) => (
              <ConnectorRow key={connector.name} connector={connector} presets={presets} />
            ))}
          </Section>
        )}
        {google.trouble && <GoogleTrouble trouble={google.trouble} />}
        {google.overview && shownServices.length > 0 && <GoogleServices overview={{ ...google.overview, services: shownServices }} />}
        <SlackSection overview={showsSlack ? slack.overview : null} trouble={slack.trouble} />
        {canAdd && (
          <Section title="Add a connector">
            {shownPresets.map((preset) => (
              <PresetRow key={preset.id} preset={preset} connected={connectors.some((connector) => connector.preset === preset.id)} />
            ))}
            {showsOwnServer && (
              <Row label={OWN_SERVER.label} note={OWN_SERVER.note} lead={<Tile preset={null} />}>
                <button className="pill is-quiet" data-preset="custom" aria-label="Add your own server" onClick={openCustom}>
                  Add
                </button>
              </Row>
            )}
          </Section>
        )}
        {hasLoaded && shownConnectors.length + shownServices.length === 0 && !showsSlack && !canAdd && <p className="apps-none">No apps match that search.</p>}
      </div>
    </>
  );
}

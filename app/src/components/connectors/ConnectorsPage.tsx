import { useEffect, useRef, useState, type ReactNode } from "react";
import { isSimulated } from "../../native/bridge";
import { openMenu } from "../../ui/overlay-state";
import { skills, useSkills } from "../../ui/skills";
import { openSettings } from "../dialogs/settings";
import { openCreateBot } from "../dialogs/bot-dialogs";
import { Avatar } from "../Avatar";
import obsidianLogo from "../../assets/obsidian.svg";
import slackLogo from "../../assets/slack/slack.svg?raw";
import type { Connector, Preset } from "../../core/connectors/types";
import { Icon } from "../Icon";
import { Row } from "../dialogs/setting-rows";
import "./connectors.css";
import "./marketplace.css";
import { openConnector } from "./ConnectorDialog";
import { EnableSwitch } from "./EnableSwitch";
import { openCustom, openPreset } from "./ConnectorForm";
import { CONNECT_ALL, ConnectAllGoogle, GoogleServices, GoogleTrouble, LOGOS } from "./google/GoogleSection";
import { useGoogle } from "./google/state";
import { HealthBadge, ReconnectButton } from "./Health";
import { SlackRow } from "./slack/SlackSection";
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
      <button className="pill is-quiet" data-preset={preset.id} aria-label={preset.githubApp && !connected ? "Sign in with GitHub" : `Connect ${preset.label}`} onClick={() => openPreset(preset)}>
        {connected ? "Set up again" : preset.githubApp ? "Sign in with GitHub" : "Connect"}
      </button>
    </Row>
  );
}

const OWN_SERVER = { label: "Your own server", note: "Any MCP server, on this computer or at a web address" };
const categories = ["All", "Productivity", "Communication", "Developer tools", "Skills"] as const;
const extra = ["Recommended for you", "Custom servers", "Connector presets", "Connected"] as const;
type Category = typeof categories[number] | typeof extra[number];

function Group({ title, action, viewAll, children }: { title: string; action?: ReactNode; viewAll?: (() => void) | undefined; children: ReactNode }) {
  return (
    <section className="apps-group">
      <header>
        <h3>{title}</h3>
        {action}
        {viewAll && <button onClick={viewAll}>View all</button>}
      </header>
      <div className="apps-grid">{children}</div>
    </section>
  );
}

const templates = [
  { shape: "nova", color: "blue" },
  { shape: "clover", color: "green" },
  { shape: "gem", color: "purple" },
  { shape: "pebble", color: "orange" },
] as const;

function BotTemplates() {
  return (
    <button className="apps-templates" aria-haspopup="menu" onClick={(event) =>
      openMenu(event.currentTarget, templates.map((look) => ({
        label: `${look.color.charAt(0).toUpperCase()}${look.color.slice(1)} ${look.shape}`,
        run: () => openCreateBot(look),
      })), { alignEnd: true })}>
      <Avatar bot={{ id: "templates", shape: "pebble", color: "white" }} size="26px" />
      Bot templates
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 18 18 6M7 6h11v11" fill="none" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    </button>
  );
}


export function ConnectorsPage() {
  usePolling();
  const overview = useOverview();
  const trouble = useTrouble();
  const google = useGoogle();
  const slack = useSlack();
  const library = useSkills();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>("All");
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    input.current?.focus();
    void skills.load();
  }, []);
  useEffect(() => { results.current?.scrollTo(0, 0); }, [category, query]);

  const needle = query.trim().toLowerCase();
  const hit = (...texts: string[]) => texts.join(" ").toLowerCase().includes(needle);
  const all = category === "All";
  const connected = category === "Connected";
  const recommended = all || category === "Recommended for you";
  const { presets = [], connectors = [] } = overview ?? {};
  const { services = [], login } = google.overview ?? {};
  const workspaces = slack.overview?.workspaces ?? [];
  const linked = services.filter(({ accounts }) => accounts.some(({ problem }) => !problem));
  const active = connectors.filter(({ status }) => status === "connected");
  const linkedSlack = workspaces.some(({ state }) => state === "connected");
  const connectedIcons = [
    ...active.map(({ name, preset }) => <Tile key={`connector-${name}`} preset={preset} />),
    ...linked.map(({ id }) => <i key={id} className="app-tile" dangerouslySetInnerHTML={{ __html: LOGOS[id] }} />),
    ...(linkedSlack ? [<i key="slack" className="app-tile" dangerouslySetInnerHTML={{ __html: slackLogo }} />] : []),
  ];
  const presetCategory = (id: string) => id === "google-workspace" ? "Productivity" : "Developer tools";
  const shownConnectors = connectors.filter((connector) =>
    (all || connected || category === (connector.preset ? presetCategory(connector.preset) : "Custom servers")) &&
    hit(connector.name, titleOf(connector, presets), presets.find(({ id }) => id === connector.preset)?.label ?? ""),
  );
  const shownServices = services.filter(({ id, label, description, accounts }) =>
    (login?.state === "pending" && login.service === id) ||
    ((recommended || (connected && accounts.length) || category === (id === "gmail" ? "Communication" : "Productivity")) &&
      hit("Google", label, description, ...accounts.map(({ email }) => email))),
  );
  const showAllGoogle = recommended && services.length > 0 && (shownServices.length > 0 || hit(CONNECT_ALL));
  const showGoogle = showAllGoogle || shownServices.length > 0 || login?.service === "all";
  const showsSlack = !!slack.overview && (recommended || category === "Communication" || (connected && workspaces.length > 0)) &&
    hit("Slack", ...workspaces.flatMap(({ name, host }) => [name, host]));
  const shownPresets = presets.filter(({ id, label, description }) =>
    (all || category === "Connector presets" || category === presetCategory(id)) &&
    hit(label, description) && (id !== TAILNET || !connectors.some(({ preset }) => preset === id)),
  );
  const showsOwnServer = (all || category === "Custom servers") && hit(OWN_SERVER.label, OWN_SERVER.note);
  const showObsidian = (all || category === "Skills" || category === "Productivity") &&
    hit("Obsidian", "Markdown", "Bases", "JSON Canvas", "Defuddle", "Knap", "Headless", "CLI");
  const shownSkills = (library.list?.skills ?? []).filter(({ name, description, provider }) =>
    provider !== "Obsidian" &&
    (all || category === "Skills") && hit(name, description),
  );
  const hasResults = showObsidian || showGoogle || showsSlack || showsOwnServer || [shownConnectors, shownPresets, shownSkills].some((rows) => rows.length > 0);
  const hasLoaded = overview && google.overview && slack.overview && !library.loading;
  const more = extra.find((item) => item === category);
  const select = (value: Category) => {
    setCategory(value);
    setQuery("");
  };
  const viewAll = (group: Category) => all && !needle ? () => select(group) : undefined;
  return (
    <div className="apps-market">
      <header className="apps-heading">
        <h2>Connect apps</h2>
        <button aria-pressed={connected} onClick={() => select(connected ? "All" : "Connected")}>
          <span className="apps-stack" aria-hidden="true">
            {connectedIcons.slice(0, 4)}
          </span>
          {connectedIcons.length} connected <Icon name="chevronRight" size={21} />
        </button>
      </header>
      <div className="apps-tools">
        <label>
          <Icon name="search" size={22} />
          <input ref={input} type="search" placeholder="Search across apps and skills" aria-label="Search apps"
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <BotTemplates />
      </div>
      <div className="apps-categories" role="group" aria-label="Categories">
        {categories.map((item) => (
          <button key={item} aria-pressed={category === item} onClick={() => select(item)}>{item}</button>
        ))}
        <button aria-pressed={!!more} aria-haspopup="menu" onClick={(event) =>
          openMenu(event.currentTarget, extra.map((item) => ({ label: item, run: () => select(item) })))}>
          {more ?? "More"} <Icon name="chevronDown" size={20} />
        </button>
      </div>
      <div className="apps-results scrolls" ref={results}>
        {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
        {google.trouble && <GoogleTrouble trouble={google.trouble} />}
        {slack.trouble && <p className="connector-trouble" role="alert">{slack.trouble}</p>}
        {library.trouble && <p className="connector-trouble" role="alert">{library.trouble}</p>}
        {shownConnectors.length > 0 && (
          <Group title="Your connectors">
            {shownConnectors.map((connector) => <ConnectorRow key={connector.name} connector={connector} presets={presets} />)}
          </Group>
        )}
        {(showGoogle || showsSlack) && (
          <Group title={all ? "Recommended for you" : category} viewAll={viewAll("Recommended for you")}
            action={google.overview && showAllGoogle && <ConnectAllGoogle overview={google.overview} />}>
            {google.overview && showGoogle && <GoogleServices overview={{ ...google.overview, services: shownServices }} />}
            {showsSlack && slack.overview && <SlackRow overview={slack.overview} />}
          </Group>
        )}
        {showsOwnServer && (
          <Group title="Custom servers">
            <Row label={OWN_SERVER.label} note={OWN_SERVER.note} lead={<Tile preset={null} />}>
              <button className="pill is-quiet" data-preset="custom" aria-label="Add your own server" onClick={openCustom}>Add</button>
            </Row>
          </Group>
        )}
        {shownPresets.length > 0 && (
          <Group title="Connector presets" viewAll={viewAll("Connector presets")}>
            {shownPresets.map((preset) => (
              <PresetRow key={preset.id} preset={preset} connected={connectors.some((connector) => connector.preset === preset.id)} />
            ))}
          </Group>
        )}
        {(showObsidian || shownSkills.length > 0) && (
          <Group title="Skills" viewAll={viewAll("Skills")}>
            {showObsidian && (
              <Row label="Obsidian" note={library.list?.obsidian ? "7 skills installed" : "7 skills for notes, Bases and Canvas"}
                lead={<i className="app-tile"><img src={obsidianLogo} alt="" width="68%" /></i>}>
                {library.list?.obsidian ? (
                  <button className="pill is-quiet" aria-label="Manage Obsidian" onClick={() => openSettings("skills", "obsidian-bundle")}>Manage</button>
                ) : (
                  <button className="pill is-quiet" aria-label="Install Obsidian" disabled={!library.list || library.changingObsidian}
                    onClick={() => void skills.setObsidian(true)}>
                    {library.changingObsidian ? "Installing…" : "Install"}
                  </button>
                )}
              </Row>
            )}
            {shownSkills.map(({ slug, name, description }) => (
              <Row key={slug} label={name} note={description} lead={<i className="app-tile"><Icon name="page" /></i>}>
                <button className="pill is-quiet" aria-label={`Open ${name}`} onClick={() => openSettings("skills", slug)}>Open</button>
              </Row>
            ))}
          </Group>
        )}
        {!hasResults && hasLoaded && <p className="apps-none" role="status">
          {needle ? "No apps match that search." : connected ? "No connected apps yet." : "No results in this category."}
        </p>}
        {!hasResults && !hasLoaded && !trouble && !google.trouble && !slack.trouble && <p role="status">Loading apps…</p>}
      </div>
      {isSimulated && <small className="apps-demo">Simulated. Nothing connects here, and the keys you type are dropped.</small>}
    </div>
  );
}

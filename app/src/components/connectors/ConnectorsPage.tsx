import { useEffect, useRef, useState } from "react";
import { isSimulated } from "../../native/bridge";
import { openTemplates } from "../../native/templates";
import { openMenu } from "../../ui/overlay-state";
import { pulledSkills, skills, useSkills } from "../../ui/skills";
import type { SkillSummary } from "../../core/skills/types";
import { matchesCatalog } from "../../core/skills/packs";
import { matchesObsidian, Skills } from "../dialogs/skills";
import { PendingCount } from "../dialogs/pulled-skills";
import { useCatalog } from "../skills/Catalog";
import { AppSearch, type Suggestion } from "./AppSearch";
import { AppRow, openAppDetail } from "./AppDetail";
import { ConnectorDetail, openServerDetail, OWN_SERVER, Tile } from "./ConnectorDetail";
import { openObsidian } from "./ObsidianDetail";
import { openPack, PackMark } from "../skills/PackDetail";
import { openCreateBot } from "../dialogs/bot-dialogs";
import { Group } from "./AppsGroup";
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
import { CONNECT_ALL, ConnectAllGoogle, GoogleServices, GoogleTrouble, LOGOS, openGoogleDetail } from "./google/GoogleSection";
import { GoogleSharingCard } from "./google/Sharing";
import { useGoogle } from "./google/state";
import { HealthBadge, ReconnectButton } from "./Health";
import { openSlack, SlackRow } from "./slack/SlackSection";
import { useSlack } from "./slack/state";
import { useOverview, usePolling, useTrouble } from "./state";
import { noteOf, TAILNET, titleOf } from "./words";

function openPresetDetail(preset: Preset) {
  if (preset.id === "google-workspace") return openGoogleDetail(preset.id, preset.label);
  openAppDetail(preset.label, <ConnectorDetail presetId={preset.id} />);
}

function openConnectedDetail(connector: Connector, presets: readonly Preset[]) {
  const label = titleOf(connector, presets);
  if (connector.preset === "google-workspace") return openGoogleDetail(connector.preset, label, connector.name);
  openAppDetail(label, <ConnectorDetail presetId={connector.preset} name={connector.name} />);
}

function ConnectorRow({ connector, presets }: { connector: Connector; presets: readonly Preset[] }) {
  const { name, preset, status } = connector;
  return (
    <AppRow open={() => openConnectedDetail(connector, presets)} label={titleOf(connector, presets)} note={noteOf(connector)} lead={<Tile preset={preset} />}>
      <HealthBadge connector={connector} />
      {status === "error" && <ReconnectButton name={name} />}
      <button className="pill is-quiet" data-connector={name} aria-label={`Manage ${name}`} onClick={() => openConnector(name)}>
        Manage
      </button>
      <EnableSwitch connector={connector} />
    </AppRow>
  );
}

function PresetRow({ preset, connected }: { preset: Preset; connected: boolean }) {
  return (
    <AppRow open={() => openPresetDetail(preset)} label={preset.label} note={preset.description} lead={<Tile preset={preset.id} />}>
      <button className="pill is-quiet" data-preset={preset.id} aria-label={preset.githubApp && !connected ? "Sign in with GitHub" : `Connect ${preset.label}`} onClick={() => openPreset(preset)}>
        {connected ? "Set up again" : preset.githubApp ? "Sign in with GitHub" : "Connect"}
      </button>
    </AppRow>
  );
}

const categories = ["All", "Skills", "Productivity", "Communication", "Developer tools"] as const;
const extra = ["Recommended for you", "Custom servers", "Connector presets", "Connected"] as const;
const builtIn = new Set<string>([...categories, ...extra, "Bot templates"]);
type Category = typeof categories[number] | typeof extra[number] | "Bot templates" | `category:${string}`;

function BotTemplates() {
  return (
    <button className="apps-templates" title="Opens in your browser" onClick={openTemplates}>
      <Avatar bot={{ id: "templates", shape: "pebble", color: "white" }} size="26px" />
      Bot templates
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 18 18 6M7 6h11v11" fill="none" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    </button>
  );
}

interface Props {
  readonly initial: "All" | "Skills";
  readonly skill?: SkillSummary | undefined;
}

export function ConnectorsPage({ initial, skill }: Props) {
  usePolling();
  const overview = useOverview();
  const trouble = useTrouble();
  const google = useGoogle();
  const slack = useSlack();
  const library = useSkills();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>(initial);
  type Target = Pick<SkillSummary, "slug" | "pack">;
  const [focus, setFocus] = useState<Target | undefined>(skill);
  const select = (value: Category, target?: Target) => {
    setCategory(value);
    setFocus(target);
    if (target) setQuery("");
  };
  const appSection = extra.find((item) => item === category);
  const catalog = useCatalog(appSection ? null : category, query, focus?.pack, select);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void skills.load();
    void pulledSkills.load();
  }, []);
  useEffect(() => { results.current?.scrollTo(0, 0); }, [category, query]);

  const needle = query.trim().toLowerCase();
  const browseApps = needle === "app" || needle === "apps";
  const hit = (...texts: string[]) => texts.join(" ").toLowerCase().includes(needle);
  const all = category === "All";
  const catalogOnly = category === "Skills" || category === "Bot templates";
  const catalogFirst = all || catalogOnly;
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
    (browseApps || hit(connector.name, titleOf(connector, presets), presets.find(({ id }) => id === connector.preset)?.label ?? "")),
  );
  const matchedServices = services.filter(({ id, label, description, accounts }) =>
    (recommended || (connected && accounts.length) || category === (id === "gmail" ? "Communication" : "Productivity")) &&
      (browseApps || hit("Google", label, description, ...accounts.map(({ email }) => email))),
  );
  const shownServices = services.filter(service => matchedServices.includes(service) ||
    (login?.state === "pending" && login.service === service.id));
  const showAllGoogle = recommended && services.length > 0 && (shownServices.length > 0 || hit(CONNECT_ALL));
  const showGoogle = !catalogOnly && (showAllGoogle || shownServices.length > 0 || login?.service === "all");
  const showSharing = !catalogOnly && !!google.overview && !!(google.sharing || google.sharingTrouble) && (recommended || (connected && services.some(({ accounts }) => accounts.length > 0)) || category === "Productivity") &&
    hit("Google", "AI access", "sharing", "share", "privacy", ...(google.sharing?.recipients.map(({ label }) => label) ?? []));
  const showsSlack = !!slack.overview && (recommended || category === "Communication" || (connected && workspaces.length > 0)) &&
    (browseApps || hit("Slack", ...workspaces.flatMap(({ name, host }) => [name, host])));
  const shownPresets = presets.filter(({ id, label, description }) =>
    (all || category === "Connector presets" || category === presetCategory(id)) &&
    (browseApps || hit(label, description)) && (id !== TAILNET || !connectors.some(({ preset }) => preset === id)),
  );
  const showsOwnServer = (all || category === "Custom servers") && hit(OWN_SERVER.label, OWN_SERVER.note);
  const foundObsidian = (all || category === "Productivity" || category === "Skills") && (browseApps || matchesObsidian(query));
  const showObsidian = foundObsidian && (category !== "Skills" || !library.list?.obsidian);
  const matchedSkills = (library.list?.skills ?? []).filter(({ name, slug, description, provider, pack }) =>
    (all || category === "Skills") && provider !== "Obsidian" && !pack && matchesCatalog(query, name, slug, description, provider ?? ""),
  );
  const shownSkills = all ? matchedSkills : [];
  const manageObsidian = () => select("Skills", { slug: "obsidian-bundle" });
  const previewObsidian = () => openObsidian(manageObsidian);
  const suggestions: Suggestion[] = [];
  if (needle) {
    for (const connector of shownConnectors) suggestions.push({
      key: "connector:" + connector.name, label: titleOf(connector, presets), hint: connector.name,
      icon: <Tile preset={connector.preset} />, open: () => openConnectedDetail(connector, presets),
    });
    if (showsSlack) suggestions.push({ key: "slack", label: "Slack", open: openSlack,
      icon: <i className="app-tile" dangerouslySetInnerHTML={{ __html: slackLogo }} /> });
    if (foundObsidian) suggestions.push({
      key: "obsidian", label: "Obsidian", icon: <i className="app-tile"><img src={obsidianLogo} alt="" width="68%" /></i>,
      open: previewObsidian,
    });
    for (const preset of shownPresets) suggestions.push({
      key: "preset:" + preset.id, label: preset.label, icon: <Tile preset={preset.id} />, hint: "Preset",
      open: () => openPresetDetail(preset),
    });
    for (const { id, label } of matchedServices) suggestions.push({
      key: "google:" + id, label, icon: <i className="app-tile" dangerouslySetInnerHTML={{ __html: LOGOS[id] }} />,
      open: () => openGoogleDetail(id, label),
    });
    if (showsOwnServer) suggestions.push({ key: "custom", label: OWN_SERVER.label, icon: <Tile preset={null} />, open: openServerDetail });
    for (const entry of catalog.packs) suggestions.push({
      key: `pack:${entry.repository}/${entry.pack.id}`, label: entry.pack.name, hint: entry.repository,
      icon: <PackMark id={entry.pack.id} />, open: () => openPack(entry),
    });
    for (const { bot, repository } of catalog.templates) suggestions.push({
      key: `template:${repository}/${bot.id}`, label: bot.name, hint: repository,
      icon: <Avatar bot={bot} size="2em" />, open: () => openCreateBot(bot, repository),
    });
    for (const item of matchedSkills) suggestions.push({
      key: "skill:" + item.slug, label: item.name, hint: item.provider ?? "Skill",
      icon: <i className="app-tile"><Icon name="page" /></i>, open: () => select("Skills", item),
    });
  }
  const hasResults = showSharing || showObsidian || catalog.hasResults || showGoogle || showsSlack || showsOwnServer || [shownConnectors, shownPresets, shownSkills].some((rows) => rows.length > 0);
  const hasLoaded = overview && google.overview && slack.overview && !library.loading && !catalog.loading;
  const more = category.startsWith("category:") ? category.slice("category:".length) : category === "Bot templates" ? "Browse in Skydocked" : appSection;
  const otherTopics = catalog.topics.filter((topic) => !builtIn.has(topic));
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
        <AppSearch query={query} setQuery={value => { setFocus(undefined); setQuery(value); }} items={suggestions} />
        <BotTemplates />
      </div>
      <div className="apps-categories" role="group" aria-label="Categories">
        {categories.map((item) => (
          <button key={item} aria-pressed={category === item} onClick={() => select(item)} data-category={item}>
            {item}{item === "Skills" && <PendingCount />}
          </button>
        ))}
        <button aria-pressed={!!more} aria-haspopup="menu" onClick={(event) =>
          openMenu(event.currentTarget, [
            { label: "Browse in Skydocked", run: () => select("Bot templates") },
            ...otherTopics.map((topic) => ({ label: topic, run: () => select(`category:${topic}`) })),
            ...extra.map((item) => ({ label: item, run: () => select(item) })),
          ])}>
          {more ?? "More"} <Icon name="chevronDown" size={20} />
        </button>
      </div>
      <div className="apps-results scrolls" ref={results}>
        {!catalogOnly && (
          <>
            {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
            {google.trouble && <GoogleTrouble trouble={google.trouble} />}
            {slack.trouble && <p className="connector-trouble" role="alert">{slack.trouble}</p>}
            {all && library.trouble && <p className="connector-trouble" role="alert">{library.trouble}</p>}
          </>
        )}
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
        {showSharing && (
          <Group title="Google data and AI">
            <GoogleSharingCard sharing={google.sharing} trouble={google.sharingTrouble} />
          </Group>
        )}
        {catalogFirst && catalog.rows}
        {showsOwnServer && (
          <Group title="Custom servers">
            <AppRow open={openServerDetail} {...OWN_SERVER} lead={<Tile preset={null} />}>
              <button className="pill is-quiet" data-preset="custom" aria-label="Add your own server" onClick={openCustom}>Add</button>
            </AppRow>
          </Group>
        )}
        {shownPresets.length > 0 && (
          <Group title="Connector presets" viewAll={viewAll("Connector presets")}>
            {shownPresets.map((preset) => (
              <PresetRow key={preset.id} preset={preset} connected={connectors.some((connector) => connector.preset === preset.id)} />
            ))}
          </Group>
        )}
        {!catalogFirst && catalog.rows}
        {(showObsidian || shownSkills.length > 0) && (
          <Group title="Skills" viewAll={viewAll("Skills")}>
            {showObsidian && (
              <AppRow open={previewObsidian} label="Obsidian" note={library.list?.obsidian ? "7 skills installed" : "7 skills for notes, Bases and Canvas"}
                lead={<i className="app-tile"><img src={obsidianLogo} alt="" width="68%" /></i>}>
                {library.list?.obsidian ? (
                  <button className="pill is-quiet" aria-label="Manage Obsidian" onClick={manageObsidian}>Manage</button>
                ) : (
                  <button className="pill is-quiet" aria-label="Install Obsidian" disabled={!library.list || library.changingObsidian}
                    onClick={() => void skills.setObsidian(true)}>
                    {library.changingObsidian ? "Installing…" : "Install"}
                  </button>
                )}
              </AppRow>
            )}
            {shownSkills.map((item) => (
              <Row key={item.slug} label={item.name} note={item.description} lead={<i className="app-tile"><Icon name="page" /></i>}>
                <button className="pill is-quiet" aria-label={`Open ${item.name}`} onClick={() => select("Skills", item)}>Open</button>
              </Row>
            ))}
          </Group>
        )}
        {category === "Skills" && <Skills query={query.trim()} skillSlug={focus?.pack ? undefined : focus?.slug} />}
        {!hasResults && hasLoaded && <p className="apps-none" role="status">
          {needle ? "No apps match that search." : connected ? "No connected apps yet." : "No results in this category."}
        </p>}
        {!hasResults && !hasLoaded && !trouble && !google.trouble && !slack.trouble && <p role="status">Loading apps…</p>}
      </div>
      {isSimulated && <small className="apps-demo">Simulated. Nothing connects here, and the keys you type are dropped.</small>}
    </div>
  );
}

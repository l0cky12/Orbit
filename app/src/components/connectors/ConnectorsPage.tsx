import { useCallback, useEffect, useLayoutEffect, useRef, useState, Fragment, type ReactNode } from "react";
import { isSimulated } from "../../native/bridge";
import { openTemplates } from "../../native/templates";
import { openMenu } from "../../ui/overlay-state";
import { market, skills, useSkills } from "../../ui/skills";
import type { SkillSummary } from "../../core/skills/types";
import { hasUpdate, matchesCatalog, matchesPack } from "../../core/skills/packs";
import { matchesObsidian, Skills } from "../dialogs/skills";
import { CatalogStatus, useCatalog } from "../skills/Catalog";
import { AppSearch, type Suggestion } from "./AppSearch";
import { AppDetailPage, AppRow, type OpenAppDetail } from "./AppDetail";
import { ConnectorDetail, openServerDetail, OWN_SERVER, Tile } from "./ConnectorDetail";
import { ObsidianButton, openObsidian } from "./ObsidianDetail";
import { openPack, PackMark } from "../skills/PackDetail";
import { Group } from "./AppsGroup";
import obsidianLogo from "../../assets/obsidian.svg";
import slackLogo from "../../assets/slack/slack.svg?raw";
import type { Connector, Preset } from "../../core/connectors/types";
import { Icon } from "../Icon";
import { Row } from "../dialogs/setting-rows";
import { openConnector } from "./ConnectorDialog";
import { EnableSwitch } from "./EnableSwitch";
import { openPreset } from "./ConnectorForm";
import { GoogleAvailability, GoogleServiceRow, GoogleTile, GoogleTrouble, openGoogleDetail } from "./google/GoogleSection";
import { GoogleSharingCard } from "./google/Sharing";
import { sharingOnConnect, useGoogle } from "./google/state";
import { HealthBadge, ReconnectButton } from "./Health";
import { openSlack, SlackRow } from "./slack/SlackSection";
import { useSlack } from "./slack/state";
import { useOverview, usePolling, useTrouble } from "./state";
import { LEGACY_WORKSPACE, noteOf, TAILNET, titleOf } from "./words";
import { APP_CATEGORIES, catalogCategories, filterCatalog, RECOMMENDED, type CatalogItem } from "./app-search";
import "./connectors.css";
import "./marketplace.css";

interface App extends CatalogItem, Suggestion {
  row: ReactNode;
}

type Target = Pick<SkillSummary, "slug" | "pack">;

const presetCategory = (preset?: Preset) => {
  if (preset && "category" in preset && typeof preset.category === "string" && preset.category.trim()) return preset.category;
  return preset?.id === LEGACY_WORKSPACE ? "Productivity" : preset ? "Developer tools" : "Your apps";
};

const appMatches = (query: string, ...words: string[]) =>
  /^apps?$/i.test(query.trim()) || matchesCatalog(query, ...words);

function ConnectorRow({ connector, label, icon, open }: {
  connector: Connector; label: string; icon: ReactNode; open: () => void;
}) {
  const { name, status } = connector;
  return (
    <AppRow open={open} label={label} note={noteOf(connector)} lead={icon}>
      <HealthBadge connector={connector} />
      {status === "error" && <ReconnectButton name={name} />}
      <button className="pill is-quiet" data-connector={name} aria-label={`Manage ${name}`} onClick={() => openConnector(name)}>
        Manage
      </button>
      <EnableSwitch connector={connector} />
    </AppRow>
  );
}

function BotTemplates() {
  return (
    <button className="apps-templates" title="Opens in your browser" onClick={openTemplates}>
      <span className="skydocked-mark" aria-hidden="true" />
      Bot templates
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 18 18 6M7 6h11v11" fill="none" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    </button>
  );
}

export function ConnectorsPage({ initial, skill }: { initial: "All" | "Skills"; skill?: SkillSummary | undefined }) {
  usePolling();
  const overview = useOverview();
  const trouble = useTrouble();
  const google = useGoogle();
  const sharing = sharingOnConnect(google);
  const slack = useSlack();
  const library = useSkills();
  const catalog = useCatalog();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>(skill?.pack ? "All" : initial);
  const [focus, setFocus] = useState<Target | undefined>(skill);
  const [detail, setDetail] = useState<{ label: string; body: ReactNode }>();
  const results = useRef<HTMLDivElement>(null);
  const browse = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const select = (value: string, target?: Target) => {
    setCategory(value);
    setFocus(target);
    if (target) setQuery("");
  };
  const openAppDetail: OpenAppDetail = (label, body) => {
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDetail({ label, body });
  };
  const back = useCallback(() => setDetail(undefined), []);

  useEffect(() => { void skills.load(); }, []);
  useEffect(() => { results.current?.scrollTo(0, 0); }, [category, query]);
  useLayoutEffect(() => {
    if (detail || !origin.current) return;
    const previous = origin.current;
    origin.current = null;
    (browse.current?.contains(previous) ? previous : browse.current?.querySelector("input"))?.focus({ preventScroll: true });
  }, [detail]);

  useEffect(() => {
    if (focus?.pack && !catalog.loading) results.current?.querySelector<HTMLElement>("[data-pack-focus]")?.focus();
  }, [focus, catalog.loading]);

  const { presets = [], connectors = [] } = overview ?? {};
  const { services = [], login = null, configured = false } = google.overview ?? {};
  const workspaces = slack.overview?.workspaces ?? [];
  const items: App[] = [];

  for (const service of services) {
    const { id, label, description, accounts } = service;
    const managed = accounts.length > 0 || login?.service === id && login.state === "pending";
    items.push({
      key: `google:${id}`, label,
      category: id === "gmail" ? "Communication" : "Productivity",
      recommended: !managed && ["gmail", "calendar", "drive", "docs"].includes(id),
      connected: accounts.some(({ problem }) => !problem), managed,
      icon: <GoogleTile id={id} />,
      matches: value => appMatches(value, "Google", label, description, ...accounts.map(({ email }) => email)),
      open: () => openGoogleDetail(id, label, openAppDetail),
      row: <GoogleServiceRow sharing={sharing} service={service} login={login} configured={service.configured ?? configured} openDetail={openAppDetail} />,
    });
  }
  if (slack.overview) items.push({
    key: "slack", label: "Slack", category: "Communication",
    recommended: !workspaces.length, managed: workspaces.length > 0,
    connected: workspaces.some(({ state }) => state === "connected"),
    icon: <i className="app-tile slack-logo" dangerouslySetInnerHTML={{ __html: slackLogo }} />,
    matches: value => appMatches(value, "Slack", ...workspaces.flatMap(({ name, host }) => [name, host])),
    open: () => openSlack(openAppDetail),
    row: <SlackRow overview={slack.overview} openDetail={openAppDetail} />,
  });
  for (const connector of connectors) {
    const { name, preset } = connector;
    const definition = presets.find(({ id }) => id === preset);
    const label = titleOf(connector, presets);
    const icon = <Tile preset={preset} name={name} />;
    const open = () => openAppDetail(label, <ConnectorDetail presetId={preset} name={name} />);
    items.push({
      key: `connection:${name}`, label, icon, open, category: presetCategory(definition),
      connected: connector.status === "connected", managed: true, hint: name,
      matches: value => appMatches(value, name, label, definition?.label ?? ""),
      row: <ConnectorRow connector={connector} label={label} icon={icon} open={open} />,
    });
  }
  for (const preset of presets) {
    const { id, label, description } = preset;
    if (id === LEGACY_WORKSPACE) continue;
    const linked = connectors.some(({ preset: key }) => key === id);
    if (linked && (id === TAILNET || !preset.fields.length && !preset.cli)) continue;
    const icon = <Tile preset={id} />;
    const open = () => openAppDetail(label, <ConnectorDetail presetId={id} />);
    items.push({
      key: `preset:${id}`, label, icon, open, category: presetCategory(preset), recommended: id === "github" && !linked,
      matches: value => appMatches(value, label, description),
      row: (
        <AppRow open={open} label={label} note={description} lead={icon}>
          <button className="pill is-quiet" data-preset={id} aria-label={preset.githubApp && !linked ? "Sign in with GitHub" : `Connect ${label}`} onClick={() => openPreset(preset)}>
            {linked ? "Set up again" : preset.githubApp ? "Sign in with GitHub" : "Connect"}
          </button>
        </AppRow>
      ),
    });
  }
  const obsidian = <i className="app-tile"><img src={obsidianLogo} alt="" width="68%" /></i>;
  const showObsidian = () => openObsidian(openAppDetail);
  items.push({
    key: "obsidian", label: "Obsidian", category: "Productivity", icon: obsidian, open: showObsidian,
    connected: !!library.list?.obsidian, managed: !!library.list?.obsidian,
    matches: value => /^apps?$/i.test(value.trim()) || matchesObsidian(value),
    row: <AppRow open={showObsidian} label="Obsidian" note="7 skills for notes, Bases and Canvas" lead={obsidian}>
      <ObsidianButton openDetail={openAppDetail} />
    </AppRow>,
  });
  for (const entry of catalog.packs) {
    const { pack, download, repository } = entry;
    const icon = <PackMark entry={entry} />;
    const open = () => openPack(entry, openAppDetail, back);
    const focused = focus?.pack?.repository === repository && focus.pack.id === pack.id;
    const action = hasUpdate(entry) ? "Review update" : download ? "Manage" : "Connect";
    items.push({
      key: `pack:${repository}/${pack.id}`, label: pack.name, category: pack.category || "Skills", pack: true, icon, open, hint: repository,
      managed: !!download, matches: value => matchesPack(value, entry),
      row: <button className="setting-row catalog-row" data-pack={pack.id} aria-label={`${action} ${pack.name}`}
        title={`${repository} · ${pack.description}`} onClick={open}
        data-pack-focus={focused || undefined}>
        {icon}<span><b>{pack.name}</b><small>{pack.description}</small></span><span className="pill is-quiet">{action}</span>
      </button>,
    });
  }
  for (const item of library.list?.skills ?? []) {
    if (item.provider || item.pack) continue;
    const icon = <i className="app-tile"><Icon name="page" /></i>;
    const open = () => select("Skills", item);
    items.push({
      key: `skill:${item.slug}`, label: item.name, category: "Skills", icon, open, hint: "Skill",
      matches: value => matchesCatalog(value, item.name, item.slug, item.description),
      row: <Row label={item.name} note={item.description} lead={icon}>
        <button className="pill is-quiet" aria-label={`Open ${item.name}`} onClick={open}>Open</button>
      </Row>,
    });
  }
  const custom: Suggestion = {
    key: "custom", label: "Add a custom app", icon: <Tile preset={null} />,
    open: () => openServerDetail(openAppDetail),
  };
  const all = category === "All";
  const searched = !!query.trim();
  const connected = category === "Connected";
  const personal = category === "Skills";
  const visible = filterCatalog(items, category, query);
  const pending = !personal && login?.state === "pending"
    ? items.find(item => item.key === `google:${login.service}` && !visible.includes(item))
    : undefined;
  const categories = catalogCategories(items);
  const hasRecommended = items.some(item => item.recommended);
  const available = categories.filter(item => item !== "Your apps");
  const tabs = ["All", ...APP_CATEGORIES.slice(0, 5).filter(item => available.includes(item))];
  const more = [...(hasRecommended ? [RECOMMENDED] : []), ...available.filter(item => !tabs.includes(item)), "Skills"];
  const sections = all && !searched ? [
    ...(hasRecommended ? [RECOMMENDED] : []), ...categories,
  ] : [category];
  const icons = items.filter(item => item.connected);
  const showCustom = all && (!searched || appMatches(query, custom.label, OWN_SERVER.label, OWN_SERVER.note));
  const showsGoogle = visible.some(item => item.key.startsWith("google:"));
  const showSharing = !!google.overview && !!(google.sharing || google.sharingTrouble) &&
    (all || connected && services.some(({ accounts }) => accounts.length > 0) || category === "Productivity") &&
    matchesCatalog(query, "Google", "AI access", "sharing", "share", "privacy", ...(google.sharing?.recipients.map(({ label }) => label) ?? []));
  const hasResults = visible.length > 0 || showCustom || showSharing || personal;
  const hasLoaded = overview && google.overview && slack.overview && !library.loading && !catalog.loading;
  const suggestions = searched ? [...visible, ...(showCustom ? [custom] : [])] : [];

  return (
    <div className="apps-market">
      <div className="apps-browse" ref={browse} inert={!!detail}>
        <header className="apps-heading">
          <h2>Apps</h2>
          <button aria-pressed={connected} onClick={() => select(connected ? "All" : "Connected")}>
            <span className="apps-stack" aria-hidden="true">
              {icons.slice(0, 4).map(({ key, icon }) => <span key={key}>{icon}</span>)}
            </span>
            {icons.length} connected <Icon name="chevronRight" size={19} />
          </button>
        </header>
        <div className="apps-tools">
          <AppSearch query={query} setQuery={value => { setFocus(undefined); setQuery(value); }} items={suggestions} />
          <BotTemplates />
        </div>
        <div className="apps-categories" role="group" aria-label="Categories">
          {tabs.map((item) => (
            <button key={item} aria-pressed={category === item} onClick={() => select(item)} data-category={item}>{item}</button>
          ))}
          <button aria-pressed={more.includes(category)} aria-haspopup="menu" data-action="app-categories"
            data-category={more.includes(category) ? category : undefined} onClick={(event) =>
            openMenu(event.currentTarget, more.map((item) => ({
              label: item, checked: category === item, run: () => select(item),
            })))}>
            {more.includes(category) ? category : "More"} <Icon name="chevronDown" size={16} />
          </button>
        </div>
        {configured && (showsGoogle || pending) && sharing.note && <p className="google-share-note">{sharing.note}</p>}
        <div className="apps-results scrolls" ref={results}>
          {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
          {google.trouble && <GoogleTrouble trouble={google.trouble} />}
          {google.overview && showsGoogle && <GoogleAvailability overview={google.overview} />}
          {pending && <Group title="Signing in">{pending.row}</Group>}
          {slack.trouble && <p className="connector-trouble" role="alert">{slack.trouble}</p>}
          {library.trouble && <p className="connector-trouble" role="alert">{library.trouble}</p>}
          {sections.map(section => {
            const rows = !all || searched ? visible : visible.filter(item =>
              section === RECOMMENDED ? item.recommended : !item.recommended && item.category === section);
            if (!rows.length || personal) return null;
            return (
              <Group key={section} title={connected ? "Your apps" : all && searched ? "Search results" : section}
                viewAll={all && !searched && (available.includes(section) || section === RECOMMENDED) ? () => select(section) : undefined}>
                {rows.map(({ key, row }) => <Fragment key={key}>{row}</Fragment>)}
              </Group>
            );
          })}
          {showSharing && <Group title="Google data and AI"><GoogleSharingCard sharing={google.sharing} trouble={google.sharingTrouble} /></Group>}
          {(all || personal) && <CatalogStatus />}
          {personal && (
            <>
              <button className="pill is-quiet" disabled={catalog.loading} onClick={() => void market.refresh()}>Refresh catalog</button>
              {visible.some(item => item.pack) && (
                <Group title="Skill packs">
                  {visible.filter(item => item.pack).map(({ key, row }) => <Fragment key={key}>{row}</Fragment>)}
                </Group>
              )}
              <Skills query={query.trim()} skillSlug={focus?.pack ? undefined : focus?.slug} />
            </>
          )}
          {showCustom && (
            <div className="apps-custom">
              <button className="pill is-quiet" onClick={custom.open}>{custom.label}</button>
            </div>
          )}
          {!hasResults && hasLoaded && <p className="apps-none" role="status">
            {searched ? "No apps match that search." : connected ? "No connected apps yet." : "No apps in this category."}
          </p>}
          {!hasResults && !hasLoaded && !trouble && !google.trouble && !slack.trouble && <p role="status">Loading apps…</p>}
        </div>
        {isSimulated && <small className="apps-demo">Simulated. Nothing connects here, and the keys you type are dropped.</small>}
      </div>
      {detail && <AppDetailPage {...detail} back={back} />}
    </div>
  );
}

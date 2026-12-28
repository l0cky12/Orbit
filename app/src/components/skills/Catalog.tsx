import { useEffect, useRef, useState } from "react";
import { hasUpdate, matchesCatalog, matchesPack, packEntries, type PackEntry } from "../../core/skills/packs";
import type { SkillSummary } from "../../core/skills/types";
import { openMenu } from "../../ui/overlay-state";
import { market, useMarket } from "../../ui/skills";
import { Avatar } from "../Avatar";
import { Group } from "../connectors/AppsGroup";
import { openConnector } from "../connectors/ConnectorDialog";
import { openPreset } from "../connectors/ConnectorForm";
import { useOverview } from "../connectors/state";
import { oauthOf } from "../connectors/words";
import { openCreateBot } from "../dialogs/bot-dialogs";
import { Icon } from "../Icon";
import { openPack, PackMark } from "./PackDetail";

const looks = [
  { shape: "nova", color: "blue" },
  { shape: "clover", color: "green" },
  { shape: "gem", color: "purple" },
  { shape: "pebble", color: "orange" },
] as const;

function BlankBot() {
  return (
    <button className="catalog-blank" aria-haspopup="menu" onClick={(event) =>
      openMenu(event.currentTarget, looks.map((look) => ({
        label: `${look.color.charAt(0).toUpperCase()}${look.color.slice(1)} ${look.shape}`,
        run: () => openCreateBot(look),
      })), { alignEnd: true })}>
      Start blank <Icon name="chevronDown" size={16} />
    </button>
  );
}

function PackRow({ entry, focus, showSource }: { entry: PackEntry; focus: boolean; showSource: boolean }) {
  const { pack, download, repository } = entry;
  const button = useRef<HTMLButtonElement>(null);
  const update = hasUpdate(entry);
  const count = pack.skills.length;
  const label = update ? "Review update" : download ? "Manage" : "Download";
  const size = download ? `${download.skills.length} of ${download.pack.skills.length} downloaded` : `${count} ${count === 1 ? "skill" : "skills"}`;
  useEffect(() => {
    if (!focus) return;
    const timer = setTimeout(() => {
      button.current?.focus({ focusVisible: true });
      button.current?.scrollIntoView({ block: "nearest" });
    });
    return () => clearTimeout(timer);
  }, [focus]);
  return (
    <button ref={button} className="setting-row catalog-row" data-pack={pack.id}
      aria-label={`${label} ${pack.name}${showSource ? ` from ${repository}` : ""}`}
      title={showSource ? `${repository} · ${pack.description}` : pack.description}
      aria-haspopup="dialog" onClick={() => openPack(entry)}>
      <PackMark id={pack.id} />
      <span>
        <b>{pack.name}</b>
        <small>{size} · {showSource ? repository : pack.description}</small>
      </span>
      <span className="pill is-quiet">{label}</span>
    </button>
  );
}

function Filter({ title, options, value, select }: {
  title: string; options: string[]; value: string; select: (option: string) => void;
}) {
  if (options.length < 2) return null;
  return (
    <button className="catalog-filter" aria-haspopup="menu" onClick={(event) =>
      openMenu(event.currentTarget, ["", ...options].map((option) => ({
        label: option || title, checked: option === value, run: () => select(option),
      })), { alignEnd: true, width: 224 })}>
      <span>{value || title}</span> <Icon name="chevronDown" size={16} />
    </button>
  );
}

function CatalogStatus({ details }: { details: boolean }) {
  const { loading, market: { problems }, trouble } = useMarket();
  const github = useOverview();
  const connected = github?.connectors.find(({ preset }) => preset === "github");
  const preset = github?.presets.find(({ id }) => id === "github");
  if (loading) return <p className="catalog-status" role="status">Checking catalogs…</p>;
  if (!trouble && !problems.length) return null;
  return (
    <div className="catalog-status">
      <div role="status">
        {trouble && <p>{trouble}</p>}
        {problems.map(({ repository, message }) => <p key={repository}>{repository} · {message}</p>)}
      </div>
      {problems.length > 0 && (connected || preset) && (
        <button onClick={() => connected ? openConnector(connected.name) : preset && openPreset(preset)}>
          {connected ? "Manage GitHub" : "Connect GitHub"}
        </button>
      )}
      {!details && <button onClick={() => void market.refresh()}>Retry</button>}
    </div>
  );
}

type Tab = "Skills" | "Bot templates";

function useCatalogRefresh() {
  const overview = useOverview();
  const github = overview?.connectors.find(({ preset, enabled }) => preset === "github" && enabled);
  const auth = github && oauthOf(github.server);
  const connection = overview && JSON.stringify([github?.name, github?.status, auth?.signedIn, auth?.account, auth?.installations]);
  const previous = useRef(connection);
  useEffect(() => { void market.refresh(true); }, []);
  useEffect(() => {
    const prior = previous.current;
    previous.current = connection;
    if (prior && connection && prior !== connection && github?.status !== "connecting") void market.refresh(true);
  }, [connection, github?.status]);
}

export function useCatalog(category: string | null, query: string, focus: SkillSummary["pack"], select: (tab: Tab) => void) {
  useCatalogRefresh();
  const { market: data, loading, trouble } = useMarket();
  const [chosenSource, setSource] = useState("");
  const [chosenTopic, setTopic] = useState("");
  const all = category === "All";
  const skills = category === "Skills";
  const templates = category === "Bot templates";
  const details = skills || templates;
  const searched = !!query.trim();
  const entries = packEntries(data);
  const bots = data.catalogs.flatMap(({ repository, templates }) => templates.map((bot) => ({ repository, bot })));
  const sources = [...new Set([...data.catalogs, ...data.downloads].map(({ repository }) => repository))];
  const source = details && sources.includes(chosenSource) ? chosenSource : "";
  // More covers every catalog. The filter inside each tab only shows relevant categories.
  const topics = [...new Set([...entries.map(({ pack }) => pack.category), ...bots.map(({ bot }) => bot.category)])].sort();
  const choices = [...new Set([
    ...entries.filter(({ repository }) => !templates && (!source || source === repository)).map(({ pack }) => pack.category),
    ...bots.filter(({ repository }) => !skills && (!source || source === repository)).map(({ bot }) => bot.category),
  ])].sort();
  const topic = choices.includes(chosenTopic) ? chosenTopic : "";
  const filter = all ? "" : details ? topic : category?.replace(/^category:/, "");
  const matches = (repo: string, name: string) => category !== null && (!source || source === repo) && (!filter || filter === name);
  const packs = entries.filter((entry) => !templates && matches(entry.repository, entry.pack.category) && matchesPack(query, entry));
  const shown = bots.filter(({ bot, repository }) => !skills && matches(repository, bot.category) &&
    matchesCatalog(query, repository, bot.id, bot.name, bot.category, bot.description));
  const preview = all && !searched;
  const count = packs.length + shown.length;

  useEffect(() => {
    setSource("");
    setTopic("");
  }, [category]);

  const controls = (
    <div className="catalog-controls">
      {skills && !searched && packs.length > 4 && (
        <button className="catalog-jump" title="Jump to personal and provider skills" onClick={(event) => {
          const section = event.currentTarget.closest(".apps-results")?.querySelector<HTMLElement>(".skills");
          section?.focus({ preventScroll: true });
          section?.scrollIntoView({ block: "start" });
        }}>Manage skills</button>
      )}
      <Filter title="All catalogs" options={sources} value={source} select={(value) => { setSource(value); setTopic(""); }} />
      <Filter title="All categories" options={choices} value={topic} select={setTopic} />
      <button disabled={loading} aria-label="Refresh catalog" title="Refresh catalog" onClick={() => void market.refresh()}>
        <Icon name="refresh" size={18} />
      </button>
      {templates && <BlankBot />}
    </div>
  );
  const rows = (
    <>
      {(skills || packs.length > 0) && (
        <Group title="Skill packs" action={skills && controls} viewAll={preview ? () => select("Skills") : undefined}>
          {(preview ? packs.slice(0, 4) : packs).map((entry) => (
            <PackRow key={`${entry.repository}/${entry.pack.id}`} entry={entry} showSource={sources.length > 1}
              focus={entry.repository === focus?.repository && entry.pack.id === focus.id} />
          ))}
        </Group>
      )}
      {(templates || shown.length > 0) && (
        <Group title="Bot templates" action={templates && controls} viewAll={preview ? () => select("Bot templates") : undefined}>
          {(preview ? shown.slice(0, 4) : shown).map(({ repository, bot }) => (
            <button key={`${repository}/${bot.id}`} className="setting-row catalog-row" data-template={bot.id}
              aria-label={`Review ${bot.name} template${sources.length > 1 ? ` from ${repository}` : ""}`}
              title={bot.description} aria-haspopup="dialog" onClick={() => openCreateBot(bot, repository)}>
              <Avatar bot={bot} size="var(--tile)" />
              <span><b>{bot.name}</b><small>{sources.length > 1 ? `${repository} · ` : ""}{bot.description}</small></span>
              <span className="pill is-quiet">Review</span>
            </button>
          ))}
        </Group>
      )}
      {(details || (all && searched)) && <CatalogStatus details={details} />}
      {details && !count && !loading && !trouble && !data.problems.length && (
        <p className="catalog-status" role="status">{templates ? "No bot templates match." : "No skill packs match."}</p>
      )}
    </>
  );
  const showingStatus = all && searched && (loading || !!trouble || data.problems.length > 0);
  return { rows, topics, packs, templates: shown, hasResults: count > 0 || details || showingStatus, loading };
}

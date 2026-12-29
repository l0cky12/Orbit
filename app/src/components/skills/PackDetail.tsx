import { useRef, useState } from "react";
import { hasUpdate, packChange, type PackChange, type PackEntry } from "../../core/skills/packs";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { market, useSkills } from "../../ui/skills";
import { AppDetail, type OpenAppDetail } from "../connectors/AppDetail";
import { ask } from "../dialogs/form";
import { Row, Section } from "../dialogs/setting-rows";
import { Icon } from "../Icon";
import lauren from "../../assets/marketplace/lauren-tan.jpg";
import matt from "../../assets/marketplace/matt-pocock.jpg";
import "./packs.css";

const portraits = new Map([
  ["l0cky12/Orbal-market/pstack", lauren],
  ["l0cky12/Orbal-market/matt-pocock", matt],
]);

export function PackMark({ entry }: { entry: PackEntry }) {
  const { repository, pack: { id } } = entry;
  const portrait = portraits.get(`${repository}/${id}`);
  if (portrait) return <img className="app-tile" src={portrait} alt="" />;
  return (
    <i className="app-tile pack-mark" data-mark={id} aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
        <path d="m3 21 13 7 13-7M3 16l13 7 13-7" />
        <path d="m3 11 13-7 13 7-13 7Z" fill="currentColor" strokeWidth="1.5" />
      </svg>
    </i>
  );
}

const FIRST_SKILLS = 5;
type SkillPreview = { skillId: string; text?: string; problem?: string };

function Preview({ text, problem }: SkillPreview) {
  if (problem) return <p className="pack-error" role="alert">{problem}</p>;
  if (!text) return <p role="status">Loading skill…</p>;
  return <pre className="scrolls" role="region" tabIndex={0} aria-label="Skill instructions">{text}</pre>;
}

function PackDetail({ entry, done }: { entry: PackEntry; done: () => void }) {
  const { repository, download, offline } = entry;
  const saved = useSkills().list?.skills ?? [];
  const [reviewing, setReviewing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<SkillPreview>();
  const [trouble, setTrouble] = useState<string>();
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const update = hasUpdate(entry);
  const pack = reviewing ? entry.pack : download?.pack ?? entry.pack;
  const available = download && !reviewing && (offline || update)
    ? pack.skills.filter(({ id }) => download.skills.includes(id))
    : pack.skills;
  const remaining = available.length - FIRST_SKILLS;
  const decision = packChange(entry, { skills: entry.pack.skills.map(({ id }) => id), bots: null }, reviewing);
  const connected = download?.bots === null && download.skills.length === pack.skills.length;
  const removed = reviewing ? download?.pack.skills.filter(({ id }) =>
    download.skills.includes(id) && !pack.skills.some((item) => item.id === id)) ?? [] : [];

  const review = (show: boolean) => {
    setReviewing(show);
    setExpanded(false);
    setPreview(undefined);
    setTrouble(undefined);
  };

  const showPreview = async (skillId: string) => {
    const request = { skillId };
    setPreview(request);
    const result = await market.preview({ repository, packId: pack.id, version: pack.version, skillId }).then(
      ({ source }) => ({ skillId, text: source }),
      (error: unknown) => ({ skillId, problem: troubleOf(error) }),
    );
    setPreview((current) => current === request ? result : current);
  };

  const apply = async (change: PackChange) => {
    if (busy) return;
    setBusy(true);
    setTrouble(undefined);
    try {
      await market.change(change);
      if (root.current) done();
      toast(change.kind === "remove" ? `Uninstalled ${pack.name}` : `${pack.name} connected for all Bots`);
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };

  const uninstall = () => {
    if (!download) return;
    ask({
      title: `Uninstall ${download.pack.name}?`,
      text: "This removes the downloaded pack for all Bots. It leaves your personal skills in place.",
      confirm: "Uninstall",
      danger: true,
      onSubmit: () => void apply({ kind: "remove", repository, packId: pack.id, previous: download.revision }),
    });
  };

  const action = reviewing || (!update && decision)
    ? <button className="pill is-solid" disabled={busy || !decision} onClick={() => decision && void apply(decision)}>
      {busy ? "Saving…" : reviewing ? "Approve update" : "Connect"}
    </button>
    : null;

  return (
    <AppDetail label={pack.name} note={pack.description} lead={<PackMark entry={entry} />}
      action={action ?? (download && <button className="pill is-quiet" disabled={busy} onClick={uninstall}>
        {busy ? "Uninstalling…" : "Uninstall"}
      </button>)}>
      <div className="pack-detail" ref={root} aria-busy={busy}>
        {trouble && <p className="pack-error" role="alert">{trouble}</p>}
        <p className="pack-access">
          {reviewing ? "Approving replaces the installed copy and connects the whole pack for all Bots."
            : connected ? "Connected for all Bots."
              : download ? "This pack has limited access." : "Connecting makes every skill in this pack available to all Bots."}
        </p>
        {offline && <p className="pack-access">The catalog is unavailable. You can still read or uninstall the downloaded skills.</p>}
        {download && !reviewing && action && (
          <button className="pill is-quiet" disabled={busy} onClick={uninstall}>Uninstall</button>
        )}
        {update && (
          <div className="pack-update">
            <p>{reviewing ? "Bots keep using the installed copy until you approve." : "An update is available."}</p>
            <button className="pill is-quiet" disabled={busy} onClick={() => review(!reviewing)}>
              {reviewing ? "Decline update" : "Review update"}
            </button>
          </div>
        )}
        {removed.length > 0 && <p className="pack-access">This update removes {removed.map(({ name }) => name).join(", ")}.</p>}
        <Section title={`Skills (${available.length})`}>
          {(expanded ? available : available.slice(0, FIRST_SKILLS)).map(({ id, name, description, sha256 }) => {
            const previous = download?.pack.skills.find((skill) => skill.id === id);
            const status = reviewing && (!previous ? "New" : previous.sha256 !== sha256 ? "Changed" : "");
            const shown = preview?.skillId === id;
            const slug = `${pack.id}-${id}`;
            const shadowed = saved.some((skill) => skill.slug === slug && !skill.provider);
            return (
              <div className="pack-skill" key={id} data-pack-skill={id}>
                <Row label={name} note={<>{description}{status && <><br />{status}</>}
                  {shadowed && <><br />Your personal {slug} skill takes priority.</>}</>}
                  lead={<Icon name="page" size={18} />}>
                  <button className="pill is-quiet" aria-expanded={shown} aria-label={`${shown ? "Hide" : "Read"} ${name}`}
                    onClick={() => shown ? setPreview(undefined) : void showPreview(id)}>
                    {shown ? "Hide" : "Read skill"}
                  </button>
                </Row>
                {shown && <Preview {...preview} />}
              </div>
            );
          })}
          {remaining > 0 && (
            <button className="pack-more" aria-expanded={expanded} onClick={() => {
              if (expanded && !available.slice(0, FIRST_SKILLS).some(({ id }) => id === preview?.skillId)) setPreview(undefined);
              setExpanded(!expanded);
            }}>
              {expanded ? "Show fewer" : `Show ${remaining} more`}
            </button>
          )}
        </Section>
        <Section title="Developer information">
          <Row label="Developer" note={pack.author} />
          <Row label="Catalog" note={repository} />
          <Row label="Category" note={pack.category} />
          {pack.source && <Row label="Source" note={pack.source} />}
        </Section>
      </div>
    </AppDetail>
  );
}

export function openPack(entry: PackEntry, openAppDetail: OpenAppDetail, done: () => void) {
  openAppDetail(entry.pack.name, <PackDetail entry={entry} done={done} />);
}

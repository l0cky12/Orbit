import { useRef, useState } from "react";
import { hasUpdate, initialSelection, packChange, toggleId, type PackChange, type PackEntry } from "../../core/skills/packs";
import { troubleOf } from "../../native/bridge";
import { openDialog, toast } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { market, useSkills } from "../../ui/skills";
import { Icon } from "../Icon";
import { Avatar } from "../Avatar";
import { ask } from "../dialogs/form";
import "./packs.css";

export function PackMark({ id }: { id: string }) {
  return (
    <i className="app-tile pack-mark" data-mark={id} aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
        <path d="m3 21 13 7 13-7M3 16l13 7 13-7" />
        <path d="m3 11 13-7 13 7-13 7Z" fill="currentColor" strokeWidth="1.5" />
      </svg>
    </i>
  );
}

type SkillPreview = { skillId: string; text?: string; problem?: string };

function Preview({ text, problem }: SkillPreview) {
  if (problem) return <p className="pack-error" role="alert">{problem}</p>;
  if (!text) return <p role="status">Loading preview…</p>;
  return <pre className="scrolls" role="region" tabIndex={0} aria-label="Skill instructions">{text}</pre>;
}

function All({ label, selected, total, all = selected === total, onChange }: {
  label: string; selected: number; total: number; all?: boolean; onChange: (checked: boolean) => void;
}) {
  return (
    <label className="pack-all">
      <input type="checkbox" checked={all} aria-label={label} onChange={(event) => onChange(event.target.checked)}
        ref={(node) => { if (node) node.indeterminate = selected > 0 && !all; }} />
      {label}
      <small>{selected} of {total}</small>
    </label>
  );
}

function PackDetail({ entry }: { entry: PackEntry }) {
  const { repository, download, offline } = entry;
  const bots = useWorld((world) => world.bots);
  const saved = useSkills().list?.skills ?? [];
  const [selection, setSelection] = useState(() => initialSelection(entry));
  const [updating, setUpdating] = useState(hasUpdate(entry));
  const [preview, setPreview] = useState<SkillPreview>();
  const [trouble, setTrouble] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [showBots, setShowBots] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pack = download && !updating ? download.pack : entry.pack;
  const localOnly = offline || (hasUpdate(entry) && !updating);
  const available = localOnly ? pack.skills.filter(({ id }) => download?.skills.includes(id)) : pack.skills;
  const ids = available.map(({ id }) => id);
  const botIds = bots.map(({ id }) => id);
  const botNames = bots.map(({ name }) => name.trim().toLowerCase());
  const duplicates = new Set(botNames.filter((name, index) => botNames.indexOf(name) !== index));
  const selected = selection.skills.filter((id) => ids.includes(id));
  const allowed = selection.bots?.filter((id) => botIds.includes(id)) ?? null;
  const decision = packChange(entry, { skills: selected, bots: allowed }, updating);
  const removed = download?.pack.skills.filter(({ id }) => download.skills.includes(id) && !selected.includes(id)) ?? [];
  const count = selected.length;
  const botCount = allowed === null ? "all bots" : `${allowed.length} ${allowed.length === 1 ? "bot" : "bots"}`;
  const summary = `${count} ${count === 1 ? "skill" : "skills"} for ${botCount}`;
  const label = updating ? "Approve update" : decision?.kind === "download" || !download ? "Approve & download" : "Save changes";

  const showPreview = async (skillId: string) => {
    const request = { skillId };
    setPreview(request);
    // A reply can arrive after the reader closed or reopened the same skill.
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
      root.current?.closest("dialog")?.close();
      toast(change.kind === "remove" ? `Removed ${pack.name}` : `${pack.name} · ${summary}`);
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };
  const remove = () => {
    if (!download) return;
    ask({
      title: `Remove ${download.pack.name}?`,
      text: "This deletes the downloaded copy and removes access for all bots. Your own skills stay in place.",
      confirm: "Remove",
      danger: true,
      onSubmit: () => void apply({ kind: "remove", repository, packId: pack.id, previous: download.revision }),
    });
  };

  return (
    <div className="pack-detail" ref={root} aria-busy={busy}>
      <div className="pack-scroll scrolls">
        <header className="pack-title">
          <PackMark id={pack.id} />
          <div>
            <h2>{pack.name}</h2>
            <p>{pack.author} · {pack.category}</p>
          </div>
        </header>
        <p className="pack-description">{pack.description}</p>
        <p className="pack-origin">Catalog · {repository}</p>
        {hasUpdate(entry) && (
          <div className="pack-update">
            <p>{updating ? "Review the new version. Your bots keep the saved copy until you approve." : "You’re editing access to the saved version."}</p>
            <button type="button" disabled={busy} onClick={() => {
              setUpdating(!updating);
              setPreview(undefined);
              setTrouble(undefined);
              setSelection({ ...selection, skills: initialSelection(entry).skills });
            }}>{updating ? "Manage saved copy" : "Review update"}</button>
          </div>
        )}
        {offline && <p className="pack-update">This pack is offline. You can change access to the downloaded skills.</p>}
        <button type="button" className="pack-bot-toggle" aria-expanded={showBots} onClick={() => setShowBots(!showBots)}>
          <b>Bot access</b>
          <span>{allowed === null ? "All bots" : botCount}</span>
          <Icon name={showBots ? "chevronUp" : "chevronDown"} size={16} />
        </button>
        <div className="pack-columns">
          <fieldset disabled={busy}>
            <legend>Skills</legend>
            <All label="All skills" selected={count} total={ids.length}
              onChange={(checked) => setSelection({ ...selection, skills: checked ? ids : [] })} />
            {available.map(({ id, name, description, sha256 }) => {
              const previous = download?.pack.skills.find((skill) => skill.id === id);
              const status = updating && (!previous ? "New" : previous.sha256 !== sha256 ? "Changed" : "");
              const shown = preview?.skillId === id;
              const slug = `${pack.id}-${id}`;
              const shadowed = saved.some((skill) => skill.slug === slug && !skill.provider);
              return (
                <div key={id} className="pack-skill">
                  <div>
                    <label>
                      <input type="checkbox" data-pack-skill={id} aria-label={name} checked={selected.includes(id)}
                        onChange={() => setSelection({ ...selection, skills: toggleId(selected, id) })} />
                      <span>
                        <b>{name}{status && <em>{status}</em>}</b>
                        <small>{description}</small>
                        {shadowed && <small>Your own {slug} skill takes priority.</small>}
                      </span>
                    </label>
                    <button type="button" aria-expanded={shown} aria-label={`${shown ? "Hide" : "Preview"} ${name}`}
                      onClick={() => shown ? setPreview(undefined) : void showPreview(id)}>
                      {shown ? "Hide" : "Preview"}
                    </button>
                  </div>
                  {shown && <Preview {...preview} />}
                </div>
              );
            })}
          </fieldset>
          <fieldset className="pack-bots" disabled={busy}>
            <legend>Bot access</legend>
            <All label="All bots" all={allowed === null} selected={allowed?.length ?? bots.length} total={bots.length}
              onChange={(checked) => setSelection({ ...selection, bots: checked ? null : [] })} />
            <p>{allowed === null ? "Includes bots you create later." : "Only the bots you select can use these skills."}</p>
            {allowed && allowed.length !== selection.bots?.length && <p role="status">A bot you selected is no longer in the workspace.</p>}
            {bots.map((bot) => (
              <label key={bot.id} className="pack-bot">
                <input type="checkbox" data-pack-bot={bot.id} checked={allowed === null || allowed.includes(bot.id)}
                  onChange={() => setSelection({ ...selection, bots: toggleId(allowed ?? botIds, bot.id) })} />
                <Avatar bot={bot} size="28px" />
                <span>{bot.name}{duplicates.has(bot.name.trim().toLowerCase()) && <small>{bot.id}</small>}{bot.hidden && <small>Hidden</small>}</span>
              </label>
            ))}
          </fieldset>
        </div>
      </div>
      <footer>
        {removed.length > 0 && <p className="pack-removed">Saving removes {removed.map(({ name }) => name).join(", ")}.</p>}
        {trouble && <p className="pack-error" role="alert">{trouble}</p>}
        <div className="pack-actions">
          <div role="status">
            <b>{!count ? "Select a skill" : allowed?.length === 0 ? "Select a bot" : summary}</b>
            <small>Only the selected Markdown files are saved in this workspace.</small>
          </div>
          {download && <button type="button" className="pack-remove" onClick={remove} disabled={busy}>Remove</button>}
          <button type="button" className="pill is-solid" disabled={busy || !decision} data-action="approve-pack"
            onClick={() => decision && void apply(decision)}>
            {busy ? "Saving…" : label}
          </button>
        </div>
      </footer>
    </div>
  );
}

export function openPack(entry: PackEntry) {
  openDialog({ className: "dialog-pack", label: entry.pack.name, body: <PackDetail entry={entry} /> });
}

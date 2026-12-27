import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { matchesCatalog } from "../../core/skills/packs";
import { pendingIn } from "../../core/skills/pulled";
import { slugOf, sourceOf } from "../../core/skills/slug";
import type { Skill, SkillSummary } from "../../core/skills/types";
import { troubleOf } from "../../native/bridge";
import { openDialog, toast, topDialog } from "../../ui/overlay-state";
import { pulledSkills, skills, usePulledSkills, useSkills } from "../../ui/skills";
import { Icon } from "../Icon";
import { AreaField, ask, Field, textIn } from "./form";
import { PulledReview, PulledRows, type Reviewed } from "./pulled-skills";
import { Row, Section } from "./setting-rows";

const askDelete = ({ slug, name }: SkillSummary, onDeleted: () => void) =>
  ask({
    title: `Delete ${name}?`,
    text: `This deletes the folder ${slug} with its SKILL.md and helper files. You can't undo this.`,
    confirm: "Delete",
    danger: true,
    onSubmit: () =>
      void skills.remove(slug).then(
        () => {
          toast(`Deleted ${name}`);
          onDeleted();
        },
        (error: unknown) => toast(troubleOf(error)),
      ),
  });

interface EditorProps {
  readonly skill: Skill | null;
  /** Gets the skill that the list should show next, or nothing after a delete. */
  readonly onClose: (slug?: string) => void;
}

function Editor({ skill, onClose }: EditorProps) {
  const [name, setName] = useState(skill?.name ?? "");
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.focus(), []);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    const text = { name: name.trim(), description: textIn(typed, "description").trim(), instructions: textIn(typed, "instructions").trim() };
    setBusy(true);
    setTrouble(null);
    try {
      const { slug } = await (skill ? skills.save(skill.slug, text) : skills.create(textIn(typed, "folder"), text));
      toast(`Saved ${text.name}`);
      onClose(slug);
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };

  const cancel = () => onClose(skill?.slug);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || busy) return;
    /* Restore focus to the skill being edited. */
    event.preventDefault();
    cancel();
  };

  return (
    <form
      className="skill-editor"
      aria-label={skill ? `Edit ${skill.name}` : "New skill"}
      ref={form}
      onSubmit={(event) => void onSubmit(event)}
      onKeyDown={onKeyDown}
    >
      <Field label="Name" name="name" maxLength={80} required value={name} onChange={({ target }) => setName(target.value)} />
      {!skill && (
        <Field
          label="Folder"
          name="folder"
          maxLength={64}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          title="Lowercase letters and digits, with single hyphens between them"
          spellCheck={false}
          required
          value={folder ?? slugOf(name)}
          onChange={({ target }) => setFolder(target.value)}
        />
      )}
      <AreaField label="When to use it" name="description" rows={2} maxLength={1024} required defaultValue={skill?.description} />
      <AreaField label="Instructions, in Markdown" name="instructions" rows={12} required defaultValue={skill?.instructions} />
      {skill && <p>Source: <code>{sourceOf(skill.slug)}</code></p>}
      {skill && skill.files.length > 0 && <p>Helper files: {skill.files.join(", ")}</p>}
      {trouble && <p className="skill-trouble" role="alert">{trouble}</p>}
      <footer>
        {skill && (
          <button type="button" className="pill is-danger" disabled={busy} onClick={() => askDelete(skill, () => onClose())}>
            Delete
          </button>
        )}
        <button type="button" className="pill is-quiet" disabled={busy} onClick={cancel}>Cancel</button>
        <button className="pill is-solid" disabled={busy}>Save skill</button>
      </footer>
    </form>
  );
}

export const matchesObsidian = (query: string) =>
  matchesCatalog(query, "Obsidian", "Markdown", "Bases", "JSON Canvas", "Defuddle", "Knap", "Headless", "CLI");

function SkillRows({ onOpen, query }: { onOpen: (skill: Skill) => void; query: string }) {
  const { list, trouble, changingObsidian } = useSkills();
  const pulledBroken = usePulledSkills().list?.broken ?? [];
  const [opening, setOpening] = useState(false);
  if (!list) return trouble ? null : <p role="status">Loading skills</p>;
  const own = list.skills.filter(({ provider, name, description, slug }) => !provider && matchesCatalog(query, name, description, slug));
  const broken = [...list.broken, ...pulledBroken].filter(({ folder, problem }) => matchesCatalog(query, folder, problem));
  const open = async (slug: string) => {
    if (opening) return;
    setOpening(true);
    try {
      onOpen(await skills.read(slug));
    } catch (error) {
      toast(troubleOf(error));
    } finally {
      setOpening(false);
    }
  };
  return (
    <>
      {list.obsidian && matchesObsidian(query) && (
        <Section title="Obsidian">
          <Row label="Installed skills" note="CLI features need their tools in the Bot’s environment. Open Obsidian and enable its CLI for desktop commands.">
            <button className="pill is-quiet" data-skill="obsidian-bundle" aria-label="Remove Obsidian" disabled={changingObsidian}
              onClick={() => void skills.setObsidian(false)}>
              {changingObsidian ? "Removing…" : "Remove"}
            </button>
          </Row>
          {list.skills.filter(({ provider, pack }) => !pack && provider === "Obsidian").map(({ slug, name, description }) =>
            <Row key={slug} label={name} note={description} />)}
        </Section>
      )}
      {own.length > 0 && (
        <Section title="Your skills">
          {own.map(({ slug, name, description }) => (
            <Row key={slug} label={name} note={description} source={sourceOf(slug)}>
              {/* A disabled button would drop the focus, so it would be lost when the skill cannot be opened. */}
              <button className="pill is-quiet" data-skill={slug} aria-label={`Edit ${name}`} aria-disabled={opening} onClick={() => void open(slug)}>
                Edit
              </button>
            </Row>
          ))}
        </Section>
      )}
      {!query && list.skills.length === 0 && (
        <div className="empty">
          <Icon name="page" size={22} />
          <b>No skills yet</b>
          <p>Choose a pack above or write your own with New skill.</p>
        </div>
      )}
      {broken.length > 0 && (
        <Section title="Skills with a problem">
          {broken.map(({ folder, problem }) => <Row key={folder} label={folder} note={problem}>{null}</Row>)}
        </Section>
      )}
    </>
  );
}

export function Skills({ skillSlug, query }: { skillSlug?: string | undefined; query: string }) {
  const own = useSkills();
  const pulled = usePulledSkills();
  const root = useRef<HTMLElement>(null);
  const [target, setTarget] = useState<{ row: string | null } | null>(null);
  const loading = own.loading || pulled.loading;
  const trouble = own.trouble ?? pulled.trouble;
  useEffect(() => {
    if (skillSlug) setTarget({ row: `[data-skill="${skillSlug}"]` });
  }, [skillSlug]);
  useEffect(() => {
    if (!target) return;
    const timer = setTimeout(() => {
      const row = target.row && root.current?.querySelector<HTMLElement>(target.row);
      // A palette result can already be visible while Connect apps refreshes the list.
      if (target.row && !row && loading) return;
      const button = row || root.current?.querySelector<HTMLElement>('[data-action="new-skill"]');
      (button || root.current)?.focus({ focusVisible: true });
      button?.closest(".setting-row")?.scrollIntoView({ block: "nearest" });
      setTarget(null);
    });
    return () => clearTimeout(timer);
  }, [target, loading, own.list, pulled.list]);

  // A late file read should never replace a dialog the user has opened in the meantime.
  const show = (page: { edit: Skill | null } | { review: Reviewed }) => {
    const parent = root.current?.closest("dialog");
    if (!parent || parent !== topDialog()) return;
    let row = "review" in page ? `[data-pulled="${page.review.pulled.id}"]` : page.edit ? `[data-skill="${page.edit.slug}"]` : null;
    const close = () => dialog?.close();
    const onClose = (slug?: string) => {
      row = slug ? `[data-skill="${slug}"]` : null;
      close();
    };
    openDialog({
      title: "review" in page ? "Review skill" : page.edit ? "Edit skill" : "New skill",
      className: "dialog-skill",
      body: "review" in page ? <PulledReview {...page.review} onClose={close} /> : <Editor skill={page.edit} onClose={onClose} />,
      onClose: () => setTarget({ row }),
    });
    const dialog = topDialog();
  };
  const retry = () => {
    /* The button leaves with the error, so the page takes the focus first. */
    root.current?.focus();
    void skills.load();
    void pulledSkills.load();
  };
  const refresh = async () => {
    if (loading) return;
    const known = new Set(pulledSkills.get().list?.skills.map(({ id }) => id));
    if (!(await pulledSkills.refresh())) return;
    const found = pendingIn(pulledSkills.get().list).filter(({ id }) => !known.has(id)).length;
    toast(found === 0 ? "No new skills" : `${found} new ${found === 1 ? "skill" : "skills"} to review`);
  };

  const onReview = (review: Reviewed) => show({ review });
  return (
    <section className="skills" aria-label="Personal and provider skills" aria-busy={loading} tabIndex={-1} ref={root}>
      {!query && (
        <header>
          <div>
            <h3>Manage skills</h3>
            <p>Write your own skill or approve one from a provider on this computer.</p>
          </div>
          <button className="pill is-quiet" data-action="refresh-skills" aria-disabled={loading} onClick={() => void refresh()}>Refresh providers</button>
          <button className="pill is-solid" data-action="new-skill" onClick={() => show({ edit: null })}>New skill</button>
        </header>
      )}
      {trouble && (
        <div className="skill-trouble">
          <p role="alert">{trouble}</p>
          <button className="pill is-quiet" data-action="retry-skills" onClick={retry}>Try again</button>
        </div>
      )}
      <PulledRows query={query} title="Waiting for your approval" state="pending" onReview={onReview} />
      <SkillRows query={query} onOpen={(edit) => show({ edit })} />
      <PulledRows query={query} title="Approved from your providers" state="approved" onReview={onReview} />
      <PulledRows query={query} title="Rejected" state="rejected" onReview={onReview} />
    </section>
  );
}

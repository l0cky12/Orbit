import { useEffect, useRef, useState, type ComponentProps, type FormEvent, type KeyboardEvent } from "react";
import { slugOf, sourceOf } from "../../core/skills/slug";
import type { Skill, SkillSummary } from "../../core/skills/types";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { skills, useSkills } from "../../ui/skills";
import { Icon } from "../Icon";
import { ask, Field, textIn } from "./form";
import { Row, Section } from "./setting-rows";

const AreaField = ({ label, ...area }: ComponentProps<"textarea"> & { label: string }) => (
  <label className="field">
    <span>{label}</span>
    <textarea {...area} />
  </label>
);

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
    /* Escape goes back to the list first. Without this, the browser closes all of Settings. */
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

function SkillRows({ onOpen }: { onOpen: (skill: Skill) => void }) {
  const { list, trouble } = useSkills();
  const [opening, setOpening] = useState(false);
  if (!list) return trouble ? null : <p role="status">Loading skills</p>;
  const open = async (slug: string) => {
    if (opening) return;
    setOpening(true);
    try {
      onOpen(await skills.read(slug));
    } catch (error) {
      toast(troubleOf(error));
      setOpening(false);
    }
  };
  return (
    <>
      {list.skills.length > 0 ? (
        <Section title="Your skills">
          {list.skills.map(({ slug, name, description }) => (
            <Row key={slug} label={name} note={description} source={sourceOf(slug)}>
              {/* A disabled button would drop the focus, so it would be lost when the skill cannot be opened. */}
              <button className="pill is-quiet" data-skill={slug} aria-label={`Edit ${name}`} aria-disabled={opening} onClick={() => void open(slug)}>
                Edit
              </button>
            </Row>
          ))}
        </Section>
      ) : (
        <div className="empty">
          <Icon name="page" size={22} />
          <b>No skills yet</b>
          <p>Write one with New skill, or put a folder with a SKILL.md file in skills/ in the home of agentd.</p>
        </div>
      )}
      {list.broken.length > 0 && (
        <Section title="Skills with a problem">
          {list.broken.map(({ folder, problem }) => <Row key={folder} label={folder} note={problem}>{null}</Row>)}
        </Section>
      )}
    </>
  );
}

interface SkillsProps {
  /** The skill to show first. */
  readonly item?: string | undefined;
}
export function Skills({ item }: SkillsProps) {
  const { loading, trouble } = useSkills();
  const [editing, setEditing] = useState<{ readonly skill: Skill | null } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<{ readonly slug: string | undefined } | null>(item ? { slug: item } : null);
  useEffect(() => void skills.load(), []);
  useEffect(() => {
    if (!target) return;
    /* The question before a delete can still be open here, and nothing under an open dialog takes the focus. */
    const timer = setTimeout(() => {
      const edit = target.slug && root.current?.querySelector<HTMLElement>(`[data-skill="${target.slug}"]`);
      const button = edit || root.current?.querySelector<HTMLElement>('[data-action="new-skill"]');
      button?.focus({ focusVisible: true });
      button?.closest(".setting-row")?.scrollIntoView({ block: "nearest" });
    });
    return () => clearTimeout(timer);
  }, [target]);

  const close = (slug?: string) => {
    setEditing(null);
    setTarget({ slug });
  };
  const retry = () => {
    /* The button leaves with the error, so the page takes the focus first. */
    root.current?.focus();
    void skills.load();
  };

  if (editing) return <Editor skill={editing.skill} onClose={close} />;
  return (
    <div className="skills" aria-busy={loading} tabIndex={-1} ref={root}>
      <header>
        <p>A skill is a Markdown playbook. Your Bots see each name and when to use it, and read the rest when a task needs it.</p>
        <button className="pill is-solid" data-action="new-skill" onClick={() => setEditing({ skill: null })}>New skill</button>
      </header>
      {trouble && (
        <div className="skill-trouble">
          <p role="alert">{trouble}</p>
          <button className="pill is-quiet" data-action="retry-skills" onClick={retry}>Try again</button>
        </div>
      )}
      <SkillRows onOpen={(skill) => setEditing({ skill })} />
    </div>
  );
}

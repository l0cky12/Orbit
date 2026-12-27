import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { approvalOutcome } from "../../core/text";
import type { ApprovalItem, DraftItem, FilesItem, ImagesItem, ItemRef, QuestionItem, ToolItem } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { cx } from "../../lib/cx";
import { toast } from "../../ui/overlay-state";
import { build } from "../../ui/build";
import { core } from "../../ui/session";
import { cssVars } from "../Avatar";
import { openFile } from "../dialogs/file";
import { Icon } from "../Icon";
import { FileThumb, Picture } from "../Picture";
import { openApprovalMenu } from "./menus";

type CardProps<T> = { botId: string; item: T };

const LETTERS = "ABCDEFGHIJ";
const TONES: Partial<Record<IconName, string>> = { mail: "red", terminal: "grey", calendar: "blue", page: "amber" };

const AppIcon = ({ icon }: { icon: IconName }) => (
  <span className="app-icon" style={cssVars({ "--tone": `var(--bot-${TONES[icon] ?? "blue"}-fill)` })}>
    <Icon name={icon} size={13} />
  </span>
);

export const AppLine = ({ app, icon, children }: { app: string; icon: IconName; children?: ReactNode }) => (
  <header className="card-app">
    <AppIcon icon={icon} />
    <span>{app}</span>
    {children}
  </header>
);

const Receipt = ({ app, icon, ok, note }: { app: string; icon: IconName; ok: boolean; note: string }) => (
  <section className="card receipt">
    <AppLine app={app} icon={icon}>
      <span className="receipt-note">{note}</span>
      <span className="receipt-mark" data-ok={ok}>
        <Icon name={ok ? "check" : "close"} size={12} />
      </span>
    </AppLine>
  </section>
);

export const Spinner = () => <i className="spinner" aria-hidden="true" />;

export const Fold = ({ open, children }: { open: boolean; children: ReactNode }) => (
  <div className="fold" data-open={open ? "" : undefined}>
    {children}
  </div>
);

const Chip = ({ at }: { at: number }) => <span className="chip">{LETTERS[at]}</span>;

export function QuestionCard({ botId, item }: CardProps<QuestionItem>) {
  const { title, subtitle, options, multi, other, state, answer = [], otherText = "" } = item;
  const ref: ItemRef = { botId, itemId: item.id };
  const otherField = useRef<HTMLInputElement>(null);
  const open = state === "open";
  const answered = state === "answered";

  const submit = () => {
    if (answer.length || otherText.trim()) core.answer(ref);
    else otherField.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  return (
    <section className="card question" data-state={state} aria-label="Question">
      <h3 className="card-title">{title}</h3>
      {subtitle && !answered && <p className="card-subtitle">{subtitle}</p>}
      <div className="options" role={open && !multi ? "radiogroup" : "group"}>
        {options.map((label, i) => {
          const chosen = answer.includes(i);
          const body = (
            <>
              <Chip at={i} />
              <span className="option-label">{label}</span>
            </>
          );
          if (open) {
            return (
              <button
                className="option"
                role={multi ? "checkbox" : "radio"}
                aria-checked={chosen}
                data-action="toggle-option"
                data-index={i}
                key={i}
                onClick={() => core.chooseOption({ ...ref, option: i })}
              >
                {body}
              </button>
            );
          }
          if (answered && !chosen) return null;
          return <div className="option" data-chosen={answered || undefined} key={i}>{body}</div>;
        })}
        {open && other && (
          <label className="option option-other" data-chosen={Boolean(otherText.trim())}>
            <Chip at={options.length} />
            <input
              ref={otherField}
              className="option-input"
              data-input="other"
              placeholder="Something else"
              aria-label="Something else"
              value={otherText}
              onChange={({ target }) => core.writeOther({ ...ref, text: target.value })}
              onKeyDown={onKeyDown}
            />
          </label>
        )}
        {answered && otherText && (
          <div className="option" data-chosen="true">
            <Chip at={options.length} />
            <span className="option-label">{otherText}</span>
          </div>
        )}
      </div>
      {open && (multi || other) && (
        <footer className="card-actions">
          <button className="pill is-solid" data-action="submit-question" onClick={submit}>Done</button>
        </footer>
      )}
    </section>
  );
}

export function ToolSteps({ steps }: Pick<ToolItem, "steps">) {
  return (
    <ol className="steps">
      {steps.map((step, i) => (
        <li data-state={step.done ? "done" : step.active ? "active" : "waiting"} key={i}>
          <span className="step-mark">{step.done ? <Icon name="check" size={12} /> : step.active && <Spinner />}</span>
          <span>{step.label}</span>
          {step.detail && <small>{step.detail}</small>}
        </li>
      ))}
    </ol>
  );
}

export function ToolCard({ botId, item }: CardProps<ToolItem>) {
  const { title, app, state, took, steps, expanded } = item;
  const running = state === "running";
  const open = expanded ?? running;
  const done = steps.filter((step) => step.done).length;
  const percent = (count: number) => `${(Math.max(0, count) / steps.length) * 100}%`;
  return (
    <section className="card tool" data-state={state}>
      <button
        className="tool-head"
        data-action="toggle-tool"
        aria-expanded={open}
        onClick={() => core.setExpanded({ botId, itemId: item.id, expanded: !open })}
      >
        <AppIcon icon={app} />
        <span className={cx("tool-title", running && "shimmer")}>{title}</span>
        <small>{running ? `${done} of ${steps.length}` : took}</small>
        <Icon name="chevronDown" size={14} />
      </button>
      {running && (
        <div className="meter" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={steps.length}>
          <i style={{ ...cssVars({ "--from": percent(done - 1) }), width: percent(done) }} key={done} />
        </div>
      )}
      <Fold open={open}>
        <ToolSteps steps={steps} />
      </Fold>
    </section>
  );
}

export function ApprovalCard({ botId, item, onDecide }: CardProps<ApprovalItem> & { onDecide?(allow: boolean): void }) {
  const { app, icon, state, title, body, detail, rule, always } = item;
  const [sourceExpanded, expandSource] = useState(false);
  const expanded = onDecide ? sourceExpanded : item.expanded ?? false;
  const ref: ItemRef = { botId, itemId: item.id };
  const decide = onDecide ?? ((allow: boolean) => core.resolveApproval({ ...ref, allow }));
  const outcome = approvalOutcome(item);
  if (outcome) return <Receipt app={app} icon={icon} ok={state === "allowed"} note={outcome} />;
  const busy = state === "processing";
  return (
    <section className="card approval" aria-label="Approval request">
      <AppLine app={app} icon={icon} />
      <h3 className="card-title">{title}</h3>
      <p className="card-subtitle">{body}</p>
      <button
        className="link-button"
        data-action="toggle-details-text"
        aria-expanded={expanded}
        onClick={() => onDecide ? expandSource(!expanded) : core.setExpanded({ ...ref, expanded: !expanded })}
      >
        Details <Icon name="chevronDown" size={13} />
      </button>
      <Fold open={expanded}>
        <p className="approval-detail">{detail}</p>
      </Fold>
      <div className="rule">
        <Icon name="shield" size={15} />
        <span>{always ? "Adding to your Allow rules" : "Asks every time"}</span>
        <strong>{rule}</strong>
      </div>
      <footer className="card-actions">
        <button
          className="pill is-quiet"
          data-action="approval-deny"
          disabled={busy}
          onClick={() => decide(false)}
        >
          Deny
        </button>
        <span className={build.allowRules ? "split" : undefined}>
          <button
            className="pill is-solid"
            data-action="approval-allow"
            disabled={busy}
            onClick={() => decide(true)}
          >
            {busy ? <><Spinner />Working</> : always ? "Always allow" : "Allow"}
          </button>{" "}
          {build.allowRules && (
            <button
              className="pill is-solid"
              data-action="approval-menu"
              aria-label="More allow options"
              aria-haspopup="menu"
              disabled={busy}
              onClick={({ currentTarget }) => openApprovalMenu(currentTarget, botId, item)}
            >
              <Icon name="chevronDown" size={14} />
            </button>
          )}
        </span>
      </footer>
    </section>
  );
}

export function DraftCard({ botId, item }: CardProps<DraftItem>) {
  const { app, icon, state, title, lead, leadValue, body, action } = item;
  const ref: ItemRef = { botId, itemId: item.id };
  const field = useRef<HTMLTextAreaElement>(null);
  if (state === "sent" || state === "discarded") {
    const ok = state === "sent";
    return <Receipt app={app} icon={icon} ok={ok} note={`${ok ? "Sent" : "Discarded"} · ${title.replace(/^To /, "")}`} />;
  }
  const editing = state === "editing";
  const toggleEditing = () => {
    flushSync(() => core.setDraft({ ...ref, state: editing ? "open" : "editing" }));
    field.current?.focus();
  };
  const close = (outcome: "sent" | "discarded") => () => {
    core.setDraft({ ...ref, state: outcome });
    toast(outcome === "sent" ? "Simulated. No message was sent." : "Draft discarded");
  };
  return (
    <section className="card draft" aria-label="Draft">
      <AppLine app={app} icon={icon} />
      <h3 className="card-title">{title}</h3>
      <p className="draft-lead"><span>{lead}</span>{leadValue}</p>
      <div className="draft-bar">
        <span>{editing ? "Editing" : "Preview"}</span>
        <button className="link-button" data-action="draft-edit" onClick={toggleEditing}>
          <Icon name={editing ? "check" : "edit"} size={13} />
          {editing ? "Done" : "Edit"}
        </button>
      </div>
      {editing ? (
        <textarea
          ref={field}
          className="draft-text"
          data-input="draft"
          aria-label="Message text"
          rows={7}
          value={body}
          onChange={({ target }) => core.writeDraft({ ...ref, body: target.value })}
        />
      ) : (
        <div className="draft-text">{body}</div>
      )}
      <footer className="card-actions">
        <button className="pill is-bare" data-action="draft-discard" onClick={close("discarded")}>Discard</button>
        <button className="pill is-solid" data-action="draft-send" onClick={close("sent")}>{action}</button>
      </footer>
    </section>
  );
}

export const FileCards = ({ item }: { item: FilesItem }) =>
  item.items.map((file, i) => (
    <button className="file-card" data-action="open-file" data-index={i} key={i} onClick={() => openFile(file)}>
      <FileThumb {...file} />
      <span>
        <b>{file.name}</b>
        <small>{[file.type, file.size].filter(Boolean).join(" · ")}</small>
      </span>
    </button>
  ));

export const ImageRow = ({ item }: { item: ImagesItem }) => (
  <div className="image-row" data-count={item.items.length}>
    {item.items.map((picture, i) =>
      picture.pending ? (
        <span className="image-tile is-pending" key={i} />
      ) : (
        <button
          className="image-tile"
          data-action="open-image"
          data-index={i}
          aria-label={`Open ${picture.name}`}
          key={i}
          onClick={() => openFile(picture)}
        >
          <Picture scene={picture.scene} />
        </button>
      ),
    )}
  </div>
);

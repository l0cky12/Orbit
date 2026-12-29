import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import type { Changes, Draft, DraftCard, DraftWorkspace, GmailDraft, SlackDraft } from "../../../core/cards/draft-send";
import { useStore } from "../../../lib/store";
import { AppLine, Fold, Spinner } from "../../chat/cards";
import { Icon } from "../../Icon";
import { GmailFollowUp } from "./GmailFollowUp";
import { conflictWarning, draftOnScreen, reviewedSlack, sharedEditor, type DraftEditor, type Shown } from "./editor";
import "./draft-send.css";

const POLL_MS = 4_000;

const SERVICES = {
  gmail: { app: "Gmail", icon: "mail", label: "Email draft", reply: "Replies in an existing conversation" },
  slack: { app: "Slack", icon: "hash", label: "Slack draft" },
} as const;

const recipientOf = (draft: Draft) => (draft.service === "gmail" ? draft.to : draft.target);
const isReply = (draft: Draft) => (draft.service === "gmail" ? draft.threadId : draft.threadTs) !== "";
const isSettled = ({ state }: DraftCard) => state === "sent" || state === "discarded";

function timeOf(sentAt: string): string {
  const at = new Date(sentAt);
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

interface LineProps {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly placeholder?: string;
  onChange(value: string): void;
}
const Line = ({ label, value, onChange, ...rest }: LineProps) => (
  <label className="draft-send-line">
    <span>{label}</span>
    <input data-field={label} value={value} spellCheck={label === "Subject"} autoComplete="off" onChange={({ target }) => onChange(target.value)} {...rest} />
  </label>
);

interface FieldsProps<T> {
  readonly draft: T;
  readonly disabled: boolean;
  onEdit(changes: Changes): void;
}

function GmailLines({ draft, disabled, onEdit }: FieldsProps<GmailDraft>) {
  const [asked, setAsked] = useState(false);
  const showsCopies = asked || draft.cc !== "" || draft.bcc !== "";
  const line = (label: string, key: "account" | "to" | "cc" | "bcc" | "subject", placeholder = "") => (
    <Line label={label} value={draft[key]} disabled={disabled} placeholder={placeholder} onChange={(value) => onEdit({ [key]: value })} />
  );
  return (
    <>
      {line("From", "account", "Your connected account")}
      <div className="draft-send-to">
        {line("To", "to", "name@example.com")}
        {!showsCopies && <button className="link-button" data-action="draft-send-copies" disabled={disabled} onClick={() => setAsked(true)}>Cc Bcc</button>}
      </div>
      {showsCopies && line("Cc", "cc")}
      {showsCopies && line("Bcc", "bcc")}
      {line("Subject", "subject")}
    </>
  );
}

const workspaceOf = (draft: SlackDraft, workspaces: readonly DraftWorkspace[]) => workspaces.find(({ id, host }) => draft.workspace === id || draft.workspace === host)?.id ?? "";

const SlackLines = ({ draft, workspaces, disabled, onEdit }: FieldsProps<SlackDraft> & { workspaces: readonly DraftWorkspace[] }) => (
  <>
    <label className="draft-send-line">
      <span>Workspace</span>
      <select value={workspaceOf(draft, workspaces)} disabled={disabled || workspaces.length === 0} onChange={({ target }) => onEdit({ workspace: target.value, ...(draft.workspace && { threadTs: "" }) })}>
        <option value="" disabled>Choose a workspace</option>
        {workspaces.map(({ id, name, host }) => <option key={id} value={id}>{name} ({host})</option>)}
      </select>
    </label>
    <Line label="To" value={draft.target} disabled={disabled} placeholder="#channel or @person" onChange={(target) => onEdit({ target, threadTs: "" })} />
  </>
);

const Said = ({ label, children }: { label: string; children: string }) => children !== "" && <p className="draft-lead"><span>{label}</span>{children}</p>;

const channelText = ({ name, id }: NonNullable<DraftCard["slackDelivery"]>["channel"]) => name.startsWith("@") || name === id ? name : `#${name}`;

const SlackPlace = ({ workspace, channel }: NonNullable<DraftCard["slackDelivery"]>) => (
  <>
    <Said label="Workspace">{`${workspace.name} (${workspace.host})`}</Said>
    <Said label="Channel">{channelText(channel)}</Said>
  </>
);

const SlackLink = ({ url, check = false }: { url: string; check?: boolean }) => (
  <a className="link-button" href={url} target="_blank" rel="noreferrer">{check ? "Check in Slack" : "View message in Slack"}</a>
);

function SettledCard({ card: { draft, state, sentAt, unconfirmed, slackDelivery, followUp }, editor, busy, trouble, pendingFollowUp, unsaved, conflicts }: ViewProps) {
  const [open, setOpen] = useState(false);
  const { app, icon, label } = SERVICES[draft.service];
  const isSent = state === "sent";
  const outcome = isSent ? "Sent" : unconfirmed ? "Discarded, but it may have been sent" : "Discarded";
  const recipient = slackDelivery ? `${slackDelivery.workspace.name} · ${channelText(slackDelivery.channel)}` : recipientOf(draft);
  return (
    <section className="card draft-send" data-state={state} aria-label={label}>
      <AppLine app={app} icon={icon}>
        <span className="receipt-note">{`${outcome} · ${recipient}`}</span>
        {sentAt !== null && <time dateTime={sentAt}>{timeOf(sentAt)}</time>}
        <span className="receipt-mark" data-ok={isSent}>
          <Icon name={isSent ? "check" : "close"} size={12} />
        </span>
      </AppLine>
      {slackDelivery && (isSent || unconfirmed) && <SlackLink url={slackDelivery.url} check={unconfirmed} />}
      <button className="link-button" data-action="draft-send-show" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide message" : "Show message"} <Icon name="chevronDown" size={13} />
      </button>
      <Fold open={open}>
        <div>
          {draft.service === "gmail" && (
            <>
              <Said label="From">{draft.account}</Said>
              <Said label="Cc">{draft.cc}</Said>
              <Said label="Bcc">{draft.bcc}</Said>
              <Said label="Subject">{draft.subject}</Said>
            </>
          )}
          {slackDelivery && <SlackPlace {...slackDelivery} />}
          <div className="draft-text">{draft.body}</div>
        </div>
      </Fold>
      {conflicts?.length > 0 && <LocalCopy draft={draft} unsaved={unsaved} conflicts={conflicts} editor={editor} />}
      {draft.service === "gmail" && followUp && <GmailFollowUp key={followUp.revision} original={draft} followUp={followUp} busy={busy !== null}
        pending={pendingFollowUp} setText={editor.editFollowUp} discardEdit={editor.discardFollowUpEdit} act={editor.followUp} />}
      {trouble?.from === "followUp" && <p className="draft-send-problem" role="alert">{trouble.text}</p>}
    </section>
  );
}

const keepPasteMenu = (event: MouseEvent) => {
  if (event.target instanceof Element && event.target.matches("input, textarea")) event.stopPropagation();
};

interface ViewProps extends Omit<Shown, "card"> {
  readonly card: DraftCard;
  readonly editor: DraftEditor;
}

const FAILED = { note: "Not sent", action: "Send again" };
const UNCONFIRMED = { note: "Not confirmed", action: "Send anyway" };
const PENDING = { note: "Draft", action: "Send" };

function LocalCopy({ draft, unsaved, conflicts, editor, canMerge = false }: Pick<ViewProps, "unsaved" | "conflicts" | "editor"> & { draft: Draft; canMerge?: boolean }) {
  return (
    <div className="draft-send-check">
      {!canMerge && <p>Copy your local edits before dismissing them.</p>}
      {conflicts.map(field => (
        <div key={field} className="draft-send-conflict">
          <p>Local {field}</p><pre>{unsaved[field] || "(empty)"}</pre>
          {canMerge && <><p>Saved {field}</p><pre>{Reflect.get(draft, field) || "(empty)"}</pre></>}
        </div>
      ))}
      <footer className="card-actions">
        {canMerge && <button className="pill is-bare" onClick={() => editor.resolve("local")}>Keep my edits</button>}
        <button className="pill is-bare" onClick={() => editor.resolve("remote")}>{canMerge ? "Use saved values" : "Dismiss local edits"}</button>
      </footer>
    </div>
  );
}

export function DraftSendView(props: ViewProps) {
  const { card, unsaved, busy, trouble, editor, conflicts = [] } = props;
  const [checked, setChecked] = useState<Pick<DraftCard, "id" | "revision">>();
  if (isSettled(card)) return <SettledCard {...props} />;
  const blocked = conflicts.length > 0;
  const draft = blocked && card.unconfirmed ? card.draft : draftOnScreen(card, unsaved);
  const { app, icon, label } = SERVICES[draft.service];
  const isSending = card.state === "sending" || busy === "send";
  const isSlack = draft.service === "slack";
  const isUnconfirmed = isSlack && card.unconfirmed;
  const checkSent = draft.service === "gmail" && card.unconfirmed;
  const saved = Object.keys(unsaved).length === 0;
  const checkedSent = saved && checked?.id === card.id && checked.revision === card.revision;
  const disabled = isSending || busy !== null || blocked;
  const locked = disabled || isUnconfirmed;
  const workspaces = card.slackWorkspaces ?? [];
  const reviewed = reviewedSlack(card, unsaved);
  const needsReview = isSlack && !reviewed;
  const canPost = !isSlack || workspaceOf(draft, workspaces) !== "";
  const { note, action } = card.state !== "failed" ? { ...PENDING, note: reviewed ? "Ready to send" : PENDING.note } : card.unconfirmed ? UNCONFIRMED : FAILED;
  const problems = blocked ? [conflictWarning(card)] : isSending ? [] : [...new Set([card.error, trouble?.text])].flatMap((text) => text ?? []);
  const lines = { disabled: locked, onEdit: editor.edit };
  return (
    <section className="card draft-send" data-state={isSending ? "sending" : card.state} aria-label={label} onBlur={editor.flush} onContextMenu={keepPasteMenu}>
      <AppLine app={app} icon={icon}>
        <span className="receipt-note">{isSending ? "Sending" : note}</span>
      </AppLine>
      <div className="draft-send-lines">
        {draft.service === "gmail" ? <GmailLines draft={draft} {...lines} /> : <SlackLines draft={draft} workspaces={workspaces} {...lines} />}
      </div>
      {reviewed && <div className="draft-send-destination"><SlackPlace {...reviewed} /></div>}
      {isSlack && workspaces.length === 0 && !isUnconfirmed && <p className="draft-send-problem">Slack posting is unavailable. Connect a workspace in Apps.</p>}
      {(isReply(draft) || reviewed) && (
        <p className="draft-send-reply">
          <Icon name="reply" size={13} />
          {draft.service === "gmail" ? SERVICES.gmail.reply : draft.threadTs ? `Replies in a thread (${draft.threadTs})` : "New message"}
          {isReply(draft) && <button className="link-button" data-action="draft-send-new" disabled={locked} onClick={() => editor.edit(draft.service === "gmail" ? { threadId: "" } : { threadTs: "" })}>
            Remove reply
          </button>}
        </p>
      )}
      <textarea
        className="draft-text"
        data-field="Message"
        aria-label="Message"
        rows={Math.min(14, Math.max(4, draft.body.split("\n").length))}
        value={draft.body}
        disabled={locked}
        onChange={({ target }) => editor.edit({ body: target.value })}
      />
      {problems.map((text) => <p className="draft-send-problem" role="alert" key={text}>{text}</p>)}
      {blocked && <LocalCopy draft={card.draft} unsaved={unsaved} conflicts={conflicts} editor={editor} canMerge={!isUnconfirmed && !isSending} />}
      {checkSent && !isSending && (
        <div className="draft-send-check">
          <strong>Check Sent</strong>
          <p>Look in the Sent folder of the Gmail account you used. If you find this message, discard the draft to avoid sending it twice.</p>
          <label>
            <input type="checkbox" checked={checkedSent} disabled={disabled || !saved}
              onChange={(event) => setChecked(event.target.checked ? { id: card.id, revision: card.revision } : undefined)} />
            I checked Sent. The message is missing.
          </label>
        </div>
      )}
      <footer className="card-actions">
        <button className="pill is-bare" data-action="draft-send-discard" disabled={disabled} onClick={() => void editor.discard()}>Discard</button>
        {isUnconfirmed && card.slackDelivery && <SlackLink url={card.slackDelivery.url} check />}
        {isSlack && !isUnconfirmed && (
          <button className="pill is-bare" data-action="draft-send-review" disabled={disabled || !canPost || !needsReview} onClick={() => void editor.review()}>
            {busy === "review" ? <><Spinner />Reviewing</> : "Review"}
          </button>
        )}
        {!isUnconfirmed && (!checkSent || checkedSent) && (
          <button className="pill is-solid" data-action="draft-send-send" disabled={disabled || !canPost || needsReview} onClick={() => void editor.send(checked?.revision)}>
            {isSending ? <><Spinner />Sending</> : action}
          </button>
        )}
      </footer>
    </section>
  );
}

export function DraftSendCard({ id, fallback }: { id: string; fallback: ReactNode }) {
  const editor = sharedEditor(id);
  const { card, ...shown } = useStore(editor.store, (value) => value);
  const mayChange = card === null || !isSettled(card);
  const followUp = card?.followUp;
  const hasFollowUp = !!followUp;
  useEffect(() => {
    if (hasFollowUp) editor.sync();
  }, [editor, hasFollowUp]);
  useEffect(() => {
    if (!followUp) return;
    const refresh = () => {
      if (followUp.status === "sending" || (followUp.status === "scheduled" && followUp.dueAt && Date.parse(followUp.dueAt) <= Date.now())) editor.sync();
    };
    const timer = ["scheduled", "sending"].includes(followUp.status) ? setInterval(refresh, POLL_MS) : undefined;
    addEventListener("focus", editor.sync);
    return () => {
      clearInterval(timer);
      removeEventListener("focus", editor.sync);
    };
  }, [editor, followUp]);
  useEffect(() => {
    if (!mayChange) return;
    editor.sync();
    const polls = setInterval(editor.sync, POLL_MS);
    return () => {
      clearInterval(polls);
      editor.flush();
    };
  }, [editor, mayChange]);
  return card === null ? fallback : <DraftSendView card={card} {...shown} editor={editor} />;
}

export function FollowUpNotice({ id, item }: { id: string; item: string }) {
  const card = useStore(sharedEditor(id).store, value => value.card);
  const followUp = card?.followUp;
  if (!followUp || card?.draft.service !== "gmail" || !["ready", "reviewed", "unknown", "ambiguous", "draft", "refused", "uncertain"].includes(followUp.status)) return null;
  return (
    <button className="link-button" onClick={() => {
      const target = document.querySelector<HTMLElement>(`#messages [data-id="${CSS.escape(item)}"]`);
      target?.focus();
      target?.scrollIntoView({ block: "center" });
    }}>
      Review Gmail follow-up for {card.draft.to}
    </button>
  );
}

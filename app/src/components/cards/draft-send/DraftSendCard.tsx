import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import type { Changes, Draft, DraftCard, GmailDraft, SlackDraft } from "../../../core/cards/draft-send";
import { useStore } from "../../../lib/store";
import { AppLine, Fold, Spinner } from "../../chat/cards";
import { Icon } from "../../Icon";
import { draftOnScreen, sharedEditor, type DraftEditor, type Shown } from "./editor";
import "./draft-send.css";

const POLL_MS = 4_000;

const SERVICES = {
  gmail: { app: "Gmail", icon: "mail", label: "Email draft", reply: "Replies in an existing conversation" },
  slack: { app: "Slack", icon: "hash", label: "Slack draft", reply: "Replies in a thread" },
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

const SlackLines = ({ draft, disabled, onEdit }: FieldsProps<SlackDraft>) => (
  <Line label="To" value={draft.target} disabled={disabled} placeholder="#channel or @person" onChange={(target) => onEdit({ target })} />
);

const Said = ({ label, children }: { label: string; children: string }) => children !== "" && <p className="draft-lead"><span>{label}</span>{children}</p>;

function SettledCard({ card: { draft, state, sentAt, unconfirmed } }: { card: DraftCard }) {
  const [open, setOpen] = useState(false);
  const { app, icon, label } = SERVICES[draft.service];
  const isSent = state === "sent";
  const outcome = isSent ? "Sent" : unconfirmed ? "Discarded, but it may have been sent" : "Discarded";
  return (
    <section className="card draft-send" data-state={state} aria-label={label}>
      <AppLine app={app} icon={icon}>
        <span className="receipt-note">{`${outcome} · ${recipientOf(draft)}`}</span>
        {sentAt !== null && <time dateTime={sentAt}>{timeOf(sentAt)}</time>}
        <span className="receipt-mark" data-ok={isSent}>
          <Icon name={isSent ? "check" : "close"} size={12} />
        </span>
      </AppLine>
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
          <div className="draft-text">{draft.body}</div>
        </div>
      </Fold>
    </section>
  );
}

const keepPasteMenu = (event: MouseEvent) => {
  if (event.target instanceof Element && event.target.matches("input, textarea")) event.stopPropagation();
};

interface ViewProps extends Omit<Shown, "card"> {
  readonly card: DraftCard;
  readonly editor: Pick<DraftEditor, "edit" | "flush" | "send" | "discard">;
}

const FAILED = { note: "Not sent", action: "Send again" };
const UNCONFIRMED = { note: "Not confirmed", action: "Send anyway" };
const PENDING = { note: "Draft", action: "Send" };

export function DraftSendView({ card, unsaved, busy, trouble, editor }: ViewProps) {
  if (isSettled(card)) return <SettledCard card={card} />;
  const draft = draftOnScreen(card, unsaved);
  const { app, icon, label, reply } = SERVICES[draft.service];
  const isSending = card.state === "sending" || busy === "send";
  const disabled = isSending || busy !== null;
  const { note, action } = card.state !== "failed" ? PENDING : card.unconfirmed ? UNCONFIRMED : FAILED;
  const problems = isSending ? [] : [...new Set([card.error, trouble?.text])].flatMap((text) => text ?? []);
  const lines = { disabled, onEdit: editor.edit };
  return (
    <section className="card draft-send" data-state={isSending ? "sending" : card.state} aria-label={label} onBlur={editor.flush} onContextMenu={keepPasteMenu}>
      <AppLine app={app} icon={icon}>
        <span className="receipt-note">{isSending ? "Sending" : note}</span>
      </AppLine>
      <div className="draft-send-lines">
        {draft.service === "gmail" ? <GmailLines draft={draft} {...lines} /> : <SlackLines draft={draft} {...lines} />}
      </div>
      {isReply(draft) && (
        <p className="draft-send-reply">
          <Icon name="reply" size={13} />
          {reply}
          <button className="link-button" data-action="draft-send-new" disabled={disabled} onClick={() => editor.edit(draft.service === "gmail" ? { threadId: "" } : { threadTs: "" })}>
            Remove reply
          </button>
        </p>
      )}
      <textarea
        className="draft-text"
        data-field="Message"
        aria-label="Message"
        rows={Math.min(14, Math.max(4, draft.body.split("\n").length))}
        value={draft.body}
        disabled={disabled}
        onChange={({ target }) => editor.edit({ body: target.value })}
      />
      {problems.map((text) => <p className="draft-send-problem" role="alert" key={text}>{text}</p>)}
      <footer className="card-actions">
        <button className="pill is-bare" data-action="draft-send-discard" disabled={disabled} onClick={() => void editor.discard()}>Discard</button>
        <button className="pill is-solid" data-action="draft-send-send" disabled={disabled} onClick={() => void editor.send()}>
          {isSending ? <><Spinner />Sending</> : action}
        </button>
      </footer>
    </section>
  );
}

export function DraftSendCard({ id, fallback }: { id: string; fallback: ReactNode }) {
  const editor = sharedEditor(id);
  const { card, ...shown } = useStore(editor.store, (value) => value);
  const mayChange = card === null || !isSettled(card);
  useEffect(() => {
    if (!mayChange) return;
    editor.sync();
    const polls = setInterval(editor.sync, POLL_MS);
    addEventListener("pagehide", editor.leave);
    return () => {
      clearInterval(polls);
      removeEventListener("pagehide", editor.leave);
      editor.flush();
    };
  }, [editor, mayChange]);
  return card === null ? fallback : <DraftSendView card={card} {...shown} editor={editor} />;
}

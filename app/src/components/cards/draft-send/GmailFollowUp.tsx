import { useState } from "react";
import type { Shown } from "./editor";
import { readLocal } from "../../../core/reminders";
import type { FollowUp, GmailAction, GmailDraft } from "../../../core/cards/draft-send";

const messages = {
  available: "",
  scheduled: "Check for a reply",
  ready: "No newer message in this thread.",
  answered: "A recipient replied. No follow-up needed.",
  superseded: "You sent a newer message.",
  ambiguous: "Did you get an answer? The new message could be an automatic receipt or from someone else.",
  draft: "There's already a draft. Open the conversation to finish it in Gmail.",
  unknown: "Couldn't verify the thread. Check the original Gmail connection or open Gmail.",
  reviewed: "Review the address and message. Sending will check the thread again.",
  sending: "Sending follow-up…",
  sent: "Follow-up sent.",
  uncertain: "Delivery is uncertain. Check Sent in Gmail. Skydocked won't resend.",
  refused: "Gmail refused the follow-up. Review the draft before trying again.",
};

interface Props {
  original: GmailDraft;
  followUp: FollowUp;
  busy: boolean;
  pending: Shown["pendingFollowUp"];
  setText(text: string): void;
  discardEdit(): void;
  act(action: GmailAction): Promise<void>;
}

export function GmailFollowUp({ original, followUp, busy, act, pending, setText, discardEdit }: Props) {
  const { email, threadId, revision, status, dueAt, body } = followUp;
  const [editingTime, setEditingTime] = useState(false);
  const [time, setTime] = useState("");
  const text = pending?.text ?? body;
  const changed = pending && pending.revision !== revision;
  const [later, setLater] = useState(false);
  let first = NaN;
  let second = NaN;
  if (time) {
    try {
      first = readLocal(time, false);
      second = readLocal(time, true);
    } catch { /* A skipped local hour cannot be scheduled. */ }
  }
  const due = later ? second : first;
  const validTime = due > Date.now();
  const draft = { ...original, account: email, threadId, cc: "", bcc: "", body: text };
  const composing = ["ready", "reviewed", "refused"].includes(status);
  const reviewed = status === "reviewed" && !pending;
  const active = !["available", "sending", "sent", "uncertain"].includes(status);
  const thread = `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${encodeURIComponent(threadId)}`;
  return (
    <div className="draft-send-check">
      {status === "available" && !editingTime &&
        <button className="link-button" onClick={() => setEditingTime(true)}>Check later for a reply</button>}
      {status === "available" && editingTime && <>
        <label>Check this thread in {email}
          <input type="datetime-local" value={time} disabled={busy} onChange={event => { setTime(event.target.value); setLater(false); }} />
        </label>
        {time && !validTime && <p role="alert">Choose a valid future time.</p>}
        {Number.isFinite(first) && first !== second && <label><input type="checkbox" checked={later} disabled={busy}
          onChange={event => setLater(event.target.checked)} />Use the second occurrence after the clock change</label>}
        <p>{Intl.DateTimeFormat().resolvedOptions().timeZone} · Nothing sends automatically.</p>
        <footer className="card-actions">
          <button className="pill is-bare" disabled={busy} onClick={() => setEditingTime(false)}>Cancel</button>
          <button className="pill is-solid" disabled={busy || !validTime} onClick={() => void act({ action: "schedule", revision, dueAt: new Date(due).toISOString() })}>Schedule check</button>
        </footer>
      </>}
      {status !== "available" && <>
        <p role="status">{messages[status]} {status === "scheduled" && dueAt && <time dateTime={dueAt}>{new Date(dueAt).toLocaleString()}</time>}</p>
        <a className="link-button" href={thread} target="_blank" rel="noreferrer">Open thread in Gmail</a>
      </>}
      {pending && <>
        {changed && <>
          <p role="alert">This follow-up changed elsewhere. Compare your edit with the saved message before reviewing it.</p>
          <div className="draft-text">{body || "(empty)"}</div>
        </>}
        {!composing && <div className="draft-text">{text}</div>}
        <button className="link-button" disabled={busy} onClick={discardEdit}>Discard local edit</button>
      </>}
      {composing && <>
        {!text && <button className="link-button" disabled={busy} onClick={() => setText("Hi, did you get a chance to look at my last message?")}>Draft a follow-up</button>}
        <p>From {email} to {draft.to} only</p>
        <p>Subject: {draft.subject}</p>
        <textarea className="draft-text" aria-label="Follow-up message" rows={4} disabled={busy} value={text} onChange={event => setText(event.target.value)} />
      </>}
      {!composing && !changed && body && <div className="draft-text">{body}</div>}
      {active && <footer className="card-actions">
        <button className="pill is-bare" disabled={busy} onClick={() => void act({ action: "cancel", revision })}>{body || pending ? "Discard follow-up" : "Stop check"}</button>
        {status !== "scheduled" && <button className="pill is-bare" disabled={busy || !!pending} onClick={() => void act({ action: "check", revision })}>Check again</button>}
        {composing && <button className="pill is-solid" disabled={busy || !text.trim()} onClick={() => void act({ action: reviewed ? "send" : "review", revision, draft })}>
          {reviewed ? "Send follow-up" : "Review follow-up"}
        </button>}
      </footer>}
    </div>
  );
}

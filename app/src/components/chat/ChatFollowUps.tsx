import { useEffect, useRef, useState } from "react";
import { selectionOf } from "../../core/providers/catalog";
import type { Bot } from "../../core/types";
import { isNative, shell, troubleOf, type ChatFollowUps, type FollowUpAction } from "../../native/bridge";
import { currentChoice } from "../../ui/models";
import { saveViewToDisk, useView, view } from "../../ui/session";

export function useChatFollowUps(bot: Bot, draft: string) {
  const [queue, setQueue] = useState<ChatFollowUps | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const revision = useRef(0);
  const working = useRef(false);
  useEffect(() => {
    if (!isNative) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      const before = revision.current;
      try {
        if (!working.current && !document.hidden) {
          const current = await shell.chatFollowUps(bot.id, { kind: "read" });
          if (!stopped && before === revision.current) setQueue(current);
        }
      } catch {
        // The chat connection already reports outages.
      } finally {
        if (!stopped) timer = setTimeout(() => void check(), 2500);
      }
    }
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [bot.id]);

  const text = draft.trim();
  const attempt = useView((state) => state.followUpAttempts?.[bot.id]);
  const isRetry = attempt?.text === text && (!queue || attempt.sessionId === queue.sessionId);
  async function change(action: FollowUpAction | "enqueue") {
    if (!queue || working.current) return false;
    working.current = true;
    revision.current++;
    setBusy(true);
    setProblem("");
    try {
      if (action === "enqueue") {
        const id = isRetry ? attempt.id : crypto.randomUUID();
        const saved = { id, text, sessionId: queue.sessionId };
        view.set({ followUpAttempts: { ...view.get().followUpAttempts, [bot.id]: saved } });
        if (!(await saveViewToDisk())) throw new Error("Skydocked could not save the ID for this follow-up.");
        const model = currentChoice(bot.selection);
        const selection = model ? selectionOf(model) : bot.selection;
        setQueue(await shell.chatFollowUps(bot.id, { kind: "enqueue", id, text, ...(selection && { selection }) }, queue.sessionId));
        const { drafts, followUpAttempts } = view.get();
        if (followUpAttempts?.[bot.id] === saved) {
          const { [bot.id]: _accepted, ...remaining } = followUpAttempts;
          view.set({ followUpAttempts: remaining, drafts: drafts[bot.id] === draft ? { ...drafts, [bot.id]: "" } : drafts });
        }
      } else {
        setQueue(await shell.chatFollowUps(bot.id, action, queue.sessionId));
      }
      return true;
    } catch (error) {
      setProblem(troubleOf(error));
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return { queue, busy, problem, isRetry, change };
}

export function ChatFollowUpList({ queue, busy, change }: ReturnType<typeof useChatFollowUps>) {
  const [editing, setEditing] = useState<ChatFollowUps["messages"][number] | null>(null);
  if (!queue || (!queue.paused && queue.messages.length === 0)) return null;
  const hasEditor = queue.messages.some(({ id }) => editing?.id === id);
  return (
    <details className="chat-follow-ups">
      <summary>{queue.messages.length} queued {queue.messages.length === 1 ? "message" : "messages"}{queue.paused ? " · Paused" : ""}</summary>
      <div className="chat-follow-up-actions">
        <button type="button" className="pill is-quiet" disabled={busy} onClick={() => void change({ kind: "setPaused", paused: !queue.paused })}>
          {queue.paused ? "Resume queue" : "Pause queue"}
        </button>
      </div>
      <ol>
        {queue.messages.map(({ id, text, revision }, index) => (
          <li key={id}>
            {editing?.id === id ? (
              <>
                {editing.revision !== revision && <p role="alert">This message changed. Currently queued: {text}</p>}
                <textarea aria-label={`Edit queued message ${index + 1}`} disabled={busy} value={editing.text} onChange={(event) => setEditing({ ...editing, text: event.target.value })} />
              </>
            ) : <p>{text}</p>}
            <div className="chat-follow-up-actions">
              {editing?.id === id ? (
                <>
                  <button type="button" className="pill is-quiet" disabled={busy || !editing.text.trim()} onClick={async () => {
                    if (await change({ kind: "edit", id, text: editing.text, revision })) setEditing(null);
                  }}>{editing.revision === revision ? "Save edit" : "Replace newer message"}</button>
                  <button type="button" className="pill is-bare" disabled={busy} onClick={() => setEditing(null)}>Discard edit</button>
                </>
              ) : (
                <button type="button" className="pill is-bare" disabled={busy || hasEditor || !revision} onClick={() => setEditing({ id, text, revision })}>Edit</button>
              )}
              <button type="button" className="pill is-bare" disabled={busy} onClick={async () => {
                if (await change({ kind: "cancel", id }) && editing?.id === id) setEditing(null);
              }}>Cancel message</button>
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

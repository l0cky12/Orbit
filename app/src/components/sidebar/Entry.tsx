import { useEffect, useRef, type ReactNode } from "react";
import { calm } from "../../lib/calm";
import { Notch } from "./Notch";

export interface EntryState {
  /** Waits for an answer or an approval of the user. */
  readonly asks: boolean;
  readonly busy: boolean;
  readonly unread?: boolean;
  /** Text that the user typed and did not send. */
  readonly draft: string;
}

interface EntryProps extends EntryState {
  kind: "bot" | "room";
  id: string;
  name: string;
  /** What it does now, or the last message. The list has no place for it. */
  detail?: string | undefined;
  selected: boolean;
  face: ReactNode;
  badge?: ReactNode;
  asleep?: boolean;
  onSelect: () => void;
}

// Observe the stationary buttons, not the moving avatars inside them.
let visibility: IntersectionObserver | undefined;

function observeAvatar(button: HTMLButtonElement | null) {
  if (!button || typeof IntersectionObserver === "undefined") return;
  const observer = (visibility ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting);
    }
  }));
  observer.observe(button);
  return () => observer.unobserve(button);
}

const HOP: Keyframe[] = [
  { transform: "none" },
  { transform: "scale(1.08, 0.88)", offset: 0.15 },
  { transform: "translateY(-7px) scale(0.96, 1.06)", offset: 0.45 },
  { transform: "scale(1.04, 0.96)", offset: 0.75 },
  { transform: "none" },
];

/** One line of the sidebar: a Bot or a room. Its face moves only for one of the reasons in `EntryState`. */
export function Entry({ kind, id, name, detail, selected, face, badge, asleep = false, asks, busy, unread = false, draft, onSelect }: EntryProps) {
  const faceRef = useRef<HTMLSpanElement>(null);
  const wasBusy = useRef(busy);
  useEffect(() => {
    const finished = wasBusy.current && !busy && !asks;
    wasBusy.current = busy;
    if (finished && !calm()) faceRef.current?.animate(HOP, { duration: 620, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  }, [busy, asks]);

  const word = asks ? "Asks you" : busy ? "Working" : "";
  const label = [name, word.toLowerCase(), unread && "unread", draft && "draft not sent"].filter(Boolean).join(", ");
  const title = [name, detail, draft && `Draft on this device: ${draft}`].filter(Boolean).join("\n");
  const mark = (on: boolean) => (on ? "" : undefined);
  return (
    <button
      className="row avatar-host"
      ref={observeAvatar}
      {...(kind === "bot" ? { "data-key": id, "data-action": "select-bot", "data-bot": id } : { "data-room": id })}
      data-asks={mark(asks)}
      data-busy={mark(busy)}
      data-unread={mark(unread)}
      data-asleep={mark(asleep)}
      data-draft={mark(draft !== "")}
      title={title}
      aria-label={label}
      aria-current={selected || undefined}
      onClick={onSelect}
    >
      {selected && <Notch />}
      <span className="row-lean">
        <span className="row-place" ref={faceRef}>
          {face}
          {asks && <b className="row-ask">?</b>}
          {unread && !asks && <i className="row-new" />}
        </span>
        <span className="row-text">
          <span className="row-name">{name}</span>
          {badge}
          {word ? <span className="row-word">{word}</span> : unread && <i className="row-dot" />}
        </span>
      </span>
    </button>
  );
}

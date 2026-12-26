import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Bot, Item, NoteItem, TextItem } from "../../core/types";
import { cx } from "../../lib/cx";
import { describeTool } from "../../native/events";
import { toggleSidebar } from "../../ui/actions";
import { announce } from "../../ui/overlay-state";
import { useLayout, useView, useWorld, view } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { Loading } from "../Loading";
import { fitComposer } from "../chat/fit-composer";
import { useFill } from "../chat/Chat";
import { Content } from "../chat/Messages";
import { SCROLLER_ID, useScrolling } from "../chat/scrolling";
import { client, type Approval, type RoomMember, type RoomView } from "./client";
import { openRoomMenu } from "./RoomDialogs";
import { findMembers, itemOf, mentionAt, refreshRoom, tell, useTeam, usePolling, withMention, workingLine, type Mention } from "./state";
import { WorkerPills } from "./Workers";

const POLL_MS = 1_500;

function Face({ id, size }: { id: string; size: string }) {
  const bot = useWorld((world) => world.bots.find((each) => each.id === id));
  return bot ? <Avatar bot={bot} size={size} /> : null;
}

function Head({ room }: { room: RoomView | null }) {
  const { sidebarOpen } = useLayout();
  return (
    <header className="chat-head">
      <button className="round menu-button" id="menu-button" data-action="open-drawer" aria-label="Show Bots" aria-expanded={sidebarOpen} aria-controls="sidebar" onClick={toggleSidebar}>
        <Icon name="columns" size={18} />
      </button>
      {room && (
        <>
          <h2 className="identity room-identity">
            <span className="room-faces">{room.members.slice(0, 3).map(({ id }) => <Face id={id} size="22px" key={id} />)}</span>
            <span className="identity-name">{room.title}</span>
          </h2>
          <button className="round room-more" data-action="room-menu" aria-label={`Room menu, ${room.title}`} aria-haspopup="menu" onClick={({ currentTarget }) => openRoomMenu(currentTarget, room)}>
            <Icon name="more" size={18} />
          </button>
        </>
      )}
    </header>
  );
}

const side = (item: Item) => (item.kind === "note" ? "center" : item.kind === "text" ? item.from : "bot");

function gapBefore(item: Item, before: Item | undefined) {
  if (!before) return "none";
  const now = side(item);
  const above = side(before);
  if (now === "center" || above === "center") return "center";
  if (now !== above) return "turn";
  return item.kind === "text" && item.author ? "stack" : "tight";
}

const Entry = memo(function Entry({ item, gap, botId }: { item: TextItem | NoteItem; gap: string; botId: string }) {
  const known = useWorld((world) => item.kind === "text" && world.bots.some(({ id }) => id === item.author));
  if (item.kind === "note") return <div className="msg-note" data-gap={gap} data-key={item.id}>{item.label}</div>;
  return (
    <article className={`msg from-${item.from}`} data-kind="text" data-id={item.id} data-gap={gap} data-key={item.id} tabIndex={-1}>
      <div className="msg-body">
        {item.author && !known && <span className="byline">{item.author}</span>}
        <Content item={item} botId={botId} />
      </div>
    </article>
  );
}, (before, now) => before.item.id === now.item.id && before.gap === now.gap);

function RoomApproval({ approval, name }: { approval: Approval; name: string }) {
  const [busy, setBusy] = useState(false);
  const { title } = describeTool(approval.tool, approval.input);
  const decide = (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    client?.decide(approval.sessionId, approval.callId, allow).catch(tell).finally(() => {
      setBusy(false);
      void refreshRoom();
    });
  };
  return (
    <article className="msg from-bot" data-kind="approval" data-gap="stack">
      <div className="msg-body">
        <section className="card approval room-approval" aria-label={`Approval request from ${name}`}>
          <h3 className="card-title">{`${name} wants to ${title.charAt(0).toLowerCase()}${title.slice(1)}`}</h3>
          {approval.reason && <p className="card-subtitle">{approval.reason}</p>}
          <details>
            <summary className="link-button">Details</summary>
            <pre className="approval-detail">{JSON.stringify(approval.input, null, 2)}</pre>
          </details>
          <footer className="card-actions">
            <button className="pill is-quiet" data-action="approval-deny" aria-disabled={busy} onClick={() => decide(false)}>Deny</button>
            <button className="pill is-solid" data-action="approval-allow" aria-disabled={busy} onClick={() => decide(true)}>Allow</button>
          </footer>
        </section>
      </div>
    </article>
  );
}

function Timeline({ room, items }: { room: RoomView; items: readonly (TextItem | NoteItem)[] }) {
  const seen = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    const known = seen.current;
    seen.current = new Set(room.messages.map(({ id }) => id));
    const arrived = known && room.messages.findLast((message) => message.kind === "agent" && !known.has(message.id));
    if (arrived) announce(`${arrived.authorName}: ${arrived.text}`);
  }, [room.messages]);
  return (
    <>
      {items.length === 0 && <p className="room-empty">Nothing here yet. Write below, and the lead Bot answers.</p>}
      {items.map((item, at) => (
        <Entry item={item} gap={gapBefore(item, items[at - 1])} botId={room.id} key={item.id} />
      ))}
      {room.approvals.map((approval) => (
        <RoomApproval approval={approval} name={room.members.find(({ id }) => id === approval.agentId)?.name ?? "A Bot"} key={approval.callId} />
      ))}
    </>
  );
}

function Working({ room }: { room: RoomView }) {
  const line = workingLine(room.members);
  const stop = () => void client?.stopRoom(room.id).catch(tell).finally(refreshRoom);
  const first = room.members.find(({ status }) => status !== "idle");
  return (
    <div className={line ? "status is-entering" : "status"} id="status" role="status">
      {line && first && (
        <>
          <span className="status-face"><Face id={first.id} size="22px" /></span>
          <span className="status-label shimmer">{line}</span>
          <button className="mini" data-action="stop-room" onClick={stop}>Stop</button>
        </>
      )}
    </div>
  );
}

function Mentions({ found, chosen, pick }: { found: readonly RoomMember[]; chosen: number; pick: (member: RoomMember) => void }) {
  return (
    <div className="menu picker-menu slash-menu" onMouseDown={(event) => event.preventDefault()}>
      <div className="skill-options scrolls" id="mention-options" role="listbox" aria-label="Bots in this room">
        {found.map((member, at) => (
          <button type="button" className="palette-row" role="option" id={`mention-${member.id}`} tabIndex={-1} aria-selected={at === chosen} onClick={() => pick(member)} key={member.id}>
            <i><Face id={member.id} size="24px" /></i>
            <span><b>{member.name}</b></span>
          </button>
        ))}
      </div>
    </div>
  );
}

function RoomComposer({ room }: { room: RoomView }) {
  const [text, setText] = useState("");
  const [mention, setMention] = useState<(Mention & { dismissed: boolean }) | null>(null);
  const [chosen, setChosen] = useState(0);
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ text: string; id: string } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const wordWrap = useView((v) => v.prefs.wordWrap);
  useLayoutEffect(fitComposer);

  const found = mention && !mention.dismissed ? findMembers(room.members, mention.query) : [];
  const at = Math.min(chosen, found.length - 1);
  const track = ({ value, selectionStart }: HTMLTextAreaElement) => {
    const next = mentionAt(value, selectionStart);
    if (next?.start === mention?.start && next?.query === mention?.query) return;
    setMention(next && { ...next, dismissed: false });
    setChosen(0);
  };
  const pick = (member: RoomMember) => {
    if (!mention) return;
    const next = withMention(text, mention, member.name);
    setText(next.text);
    setMention(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  const send = async () => {
    const message = text.trim();
    if (!message || busy || !client) return;
    const id = attempt.current?.text === message ? attempt.current.id : crypto.randomUUID();
    attempt.current = { text: message, id };
    setBusy(true);
    try {
      await client.post(room.id, message, id);
      attempt.current = null;
      setText((now) => (now.trim() === message ? "" : now));
      void refreshRoom();
    } catch (error) {
      tell(error);
    } finally {
      setBusy(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (found.length > 0 && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      const member = found[at];
      if (step) setChosen((at + step + found.length) % found.length);
      else if (event.key === "Escape") setMention(mention && { ...mention, dismissed: true });
      else if (member && (event.key === "Enter" || event.key === "Tab")) pick(member);
      else return sendOnEnter(event);
      return event.preventDefault();
    }
    sendOnEnter(event);
  };
  const sendOnEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || (view.get().prefs.modifierSend && !event.ctrlKey)) return;
    event.preventDefault();
    if (!event.repeat) void send();
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };
  const lead = room.members[0]?.name;
  return (
    <form className={cx("composer", text.trim() && "has-text")} id="composer" data-mode="idle" onSubmit={onSubmit}>
      <textarea
        id="composer-input"
        ref={input}
        rows={1}
        wrap={wordWrap ? "soft" : "off"}
        aria-label="Message the room"
        placeholder={lead ? `Message ${lead}, or @ a Bot` : "Message the room"}
        value={text}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={found.length > 0 ? "mention-options" : undefined}
        aria-activedescendant={found[at] && `mention-${found[at].id}`}
        onChange={({ target }) => {
          setText(target.value);
          track(target);
        }}
        onSelect={({ currentTarget }) => mention && track(currentTarget)}
        onBlur={({ relatedTarget }) => {
          if (!relatedTarget?.closest(".slash-menu")) setMention(null);
        }}
        onKeyDown={onKeyDown}
      />
      {found.length > 0 && <Mentions found={found} chosen={at} pick={pick} />}
      <span className="composer-swap">
        <button type="submit" className="composer-button is-fill send-button" aria-label="Send" disabled={busy}>
          <Icon name="arrowUp" size={16} />
        </button>
      </span>
    </form>
  );
}

export function RoomPane({ bot }: { bot: Bot }) {
  usePolling(refreshRoom, POLL_MS);
  const room = useTeam((team) => team.room);
  const items = useMemo(() => room?.messages.map(itemOf) ?? [], [room?.messages]);
  const working = room ? workingLine(room.members) : "";
  useScrolling({ botId: room?.id ?? "", items, ready: room !== null, status: undefined, dockKey: `${working} ${room?.approvals.length ?? 0} ${room?.subagents.length ?? 0}` });
  const fill = useFill(bot);
  return (
    <main className="chat room-pane" id="chat" style={fill}>
      <Head room={room} />
      <div className="chat-scroll" id={SCROLLER_ID} tabIndex={-1}>
        <div className="chat-column" id="messages" role="log" aria-live="off" aria-label="Room conversation">
          {room ? <Timeline room={room} items={items} /> : <Loading label="Opening the room" bot={bot} />}
        </div>
      </div>
      {room && (
        <div className="dock" id="dock">
          <Working room={room} />
          <WorkerPills workers={room.subagents} onChange={() => void refreshRoom()} />
          <RoomComposer room={room} key={room.id} />
        </div>
      )}
    </main>
  );
}

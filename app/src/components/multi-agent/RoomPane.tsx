import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Bot, Item, NoteItem, TextItem } from "../../core/types";
import { cx } from "../../lib/cx";
import { useBodyAttr } from "../../lib/body-attr";
import { describeTool } from "../../native/events";
import { toggleSidebar } from "../../ui/actions";
import { announce } from "../../ui/overlay-state";
import { useLayout, useView, useWorld, view } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { Loading } from "../Loading";
import { useSelection } from "../chat/use-selection";
import { fitComposer } from "../chat/fit-composer";
import { useFill } from "../chat/Chat";
import { Content } from "../chat/Messages";
import { Find } from "../chat/Find";
import { useMatches } from "../chat/use-matches";
import { SCROLLER_ID, useScrolling } from "../chat/scrolling";
import { RecordingBar } from "../recordings/RecordingBar";
import { openRoomMenu } from "../sidebar/menus";
import { client, type Approval, type RoomGather, type RoomMember, type RoomView } from "./client";
import { dismissPost, postMessage, findMembers, itemOf, memberLabel, mentionAt, refreshRoom, setSpeaker, tell, useTeam, usePolling, withMention, workingLine, writeRoomDraft, joined, type Mention } from "./state";
import { VaultApproval, vaultFormOf, WaitingCardView } from "./WaitingCards";
import { WorkerPills } from "./Workers";

const POLL_MS = 1_500;

function Face({ id, size }: { id: string; size: string }) {
  const bot = useWorld((world) => world.bots.find((each) => each.id === id));
  return bot ? <Avatar bot={bot} size={size} /> : null;
}

function Speaker({ room }: { room: RoomView }) {
  const speaker = room.members.find(({ id }) => id === room.speakerId);
  useBodyAttr("data-room-speaker", Boolean(speaker));
  if (!speaker) return null;
  return (
    <div className="room-speaker" role="status">
      <span className="worker-title">{`Only ${memberLabel(speaker, room.members)} replies`}</span>
      <button data-action="clear-speaker" aria-label="Let every Bot reply" data-tip="Let every Bot reply" onClick={() => void setSpeaker(room.id, null).catch(tell)}>
        <Icon name="close" size={13} />
      </button>
    </div>
  );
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
          <Speaker room={room} />
        </>
      )}
      <RecordingBar />
    </header>
  );
}

/** The turns of a Bot in the room. One that waits for its turn to start has no id yet. */
function runsOf({ runs, sessionId, turnId, status }: RoomMember): readonly { sessionId: string; turnId?: string; requestId?: string; status: RoomMember["status"] }[] {
  if (runs?.length) return runs;
  return status === "idle" ? [] : [{ sessionId, status, ...(turnId !== undefined && { turnId }) }];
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
}, (before, now) => before.item.id === now.item.id && before.gap === now.gap && before.item.kind === "text" && now.item.kind === "text" && before.item.md === now.item.md && before.item.replyTo === now.item.replyTo);

/** What the other Bots sent to the one that replies, folded under the message that they worked on. */
function Gather({ gather, room }: { gather: RoomGather; room: RoomView }) {
  const nameOf = (id: string) => room.members.find((member) => member.id === id)?.name;
  const speaker = nameOf(gather.speakerId) ?? "a Bot";
  const waiting = gather.waitingFor.flatMap((id) => nameOf(id) ?? []);
  const replied = new Set(gather.reports.filter(({ kind }) => kind === "agent").map(({ authorId }) => authorId)).size;
  const label = waiting.length > 0 ? `${speaker} is waiting for ${joined(waiting)}` : `${replied} ${replied === 1 ? "Bot" : "Bots"} replied to ${speaker}`;
  if (gather.reports.length === 0) return <div className="msg-note" data-gap="center">{label}</div>;
  return (
    <details className="room-gather">
      <summary><Icon name="chevronRight" size={12} />{label}</summary>
      <div className="room-reports">
        {gather.reports.map((report) => (
          <div className="room-report" key={report.id}>
            {report.kind === "note" ? report.text : (
              <>
                <b>{report.authorName}</b>
                <Content item={{ id: report.id, kind: "text", from: "bot", md: report.text }} botId={room.id} />
              </>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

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
  const form = vaultFormOf(approval);
  if (form) return (
    <article className="msg from-bot" data-kind="approval" data-gap="center">
      <div className="msg-body">
        <span className="byline">{name}</span>
        <VaultApproval approval={approval} form={form} onChange={refreshRoom} />
      </div>
    </article>
  );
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
    if (!known) return;
    const arrived = room.messages.filter((message) => message.kind === "agent" && !known.has(message.id));
    if (arrived.length) announce(arrived.map((message) => `${message.authorName}: ${message.text}`).join("\n"));
  }, [room.messages]);
  return (
    <>
      {items.length === 0 && (
        <p className="room-empty">
          {room.replyMode === "auto" ? "Send a message and the Bots will decide who should respond. " : room.speakerId ? "The speaker combines the Bots’ answers. " : room.speakerId === null ? "Every Bot replies. " : ""}
          Use @ to ask one or more Bots directly.
        </p>
      )}
      {items.map((item, at) => (
        <Fragment key={item.id}>
          <Entry item={item} gap={gapBefore(item, items[at - 1])} botId={room.id} />
          {room.gathers?.filter(({ requestId }) => requestId === item.id).map((gather) => <Gather gather={gather} room={room} key={gather.requestId} />)}
        </Fragment>
      ))}
      {room.cards?.map((card) => (
        <article className="msg from-bot" data-kind="question" data-gap="center" key={`${card.sessionId}:${card.callId}`}>
          <div className="msg-body">
            <span className="byline">{room.members.find(({ id }) => id === card.agentId)?.name ?? "A Bot"}</span>
            <WaitingCardView card={card} busy={room.members.some((member) => runsOf(member).some(({ sessionId }) => sessionId === card.sessionId))} onChange={refreshRoom} />
          </div>
        </article>
      ))}
      {room.approvals.map((approval) => (
        <RoomApproval approval={approval} name={room.members.find(({ id }) => id === approval.agentId)?.name ?? "A Bot"} key={`${approval.sessionId}:${approval.callId}`} />
      ))}
    </>
  );
}

function Working({ room }: { room: RoomView }) {
  const active = room.members.flatMap((member) => runsOf(member).map((run) => ({ ...run, id: member.id, name: member.name })));
  if (!active.length && !room.routing) return null;
  const textOf = (requestId: string | undefined) => room.messages.find(({ id }) => id === requestId)?.text;
  return (
    <div className="room-activity" role="group" aria-label="Active Bots" aria-live="polite">
      {room.routing && <span className="room-task">Choosing who should respond…</span>}
      {active.map(({ id, name, sessionId, turnId, requestId, status }) => {
        // The message only matters once a Bot works on two of them.
        const twice = active.filter((other) => other.id === id).length > 1;
        const about = twice ? textOf(requestId) : undefined;
        return (
          <div className="room-task" key={sessionId} title={about}>
            <Face id={id} size="20px" />
            <span className="worker-title">{name}</span>
            <small>{status === "waiting_approval" ? "Needs approval" : "Working"}{about && `: ${about.length > 24 ? `${about.slice(0, 23)}…` : about}`}</small>
            {turnId && (
              <button type="button" className="mini" aria-label={about ? `Stop ${name}: ${about}` : `Stop ${name}`} onClick={() => void client?.stopTurn(sessionId, turnId).catch(tell).finally(refreshRoom)}>
                <Icon name="stop" size={12} />
              </button>
            )}
          </div>
        );
      })}
      <button className="mini" data-action="stop-room" onClick={() => void client?.stopRoom(room.id).catch(tell).finally(refreshRoom)}>Stop all</button>
    </div>
  );
}

function Outbox({ room }: { room: RoomView }) {
  useLayoutEffect(fitComposer);
  const outgoing = useTeam((team) => team.outgoing);
  const pending = outgoing.filter((post) => post.roomId === room.id);
  if (!pending.length) return null;
  return (
    <div className="room-outbox" aria-live="polite">
      {pending.map(({ id, text, error }) => (
        <div key={id}>
          <span className="worker-title" title={text}>{text}</span>
          {error === undefined ? <small>Sending…</small> : (
            <>
              <small title={error}>Send unconfirmed</small>
              <button className="mini" onClick={() => void postMessage(room.id, text, id)}>Retry</button>
              <button className="mini" onClick={() => dismissPost(id)}>Dismiss</button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

function mentionName(member: RoomMember, members: readonly RoomMember[]) {
  const name = member.name.trim();
  const key = name.toLowerCase();
  const ambiguous = members.some((other) => other.id !== member.id && (other.name.trim().toLowerCase() === key || other.id.toLowerCase() === key));
  return ambiguous ? member.id : name;
}

function Mentions({ members, found, chosen, pick }: { members: readonly RoomMember[]; found: readonly RoomMember[]; chosen: number; pick: (member: RoomMember) => void }) {
  return (
    <div className="menu picker-menu slash-menu" onMouseDown={(event) => event.preventDefault()}>
      <div className="skill-options scrolls" id="mention-options" role="listbox" aria-label="Bots in this room">
        {found.map((member, at) => (
          <button type="button" className="palette-row" role="option" id={`mention-${member.id}`} tabIndex={-1} aria-selected={at === chosen} onClick={() => pick(member)} key={member.id}>
            <i><Face id={member.id} size="24px" /></i>
            <span><b>{member.name}</b>{mentionName(member, members) === member.id && <small>@{member.id}</small>}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function RoomComposer({ room }: { room: RoomView }) {
  const text = useTeam((team) => team.drafts.get(room.id) ?? "");
  const setText = (next: string) => writeRoomDraft(room.id, next);
  const [mention, setMention] = useState<(Mention & { dismissed: boolean }) | null>(null);
  const [chosen, setChosen] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const pickedCaret = useRef<number | null>(null);
  useSelection(text, setText);
  const spelling = useView((v) => v.prefs.spelling);
  const wordWrap = useView((v) => v.prefs.wordWrap);
  useLayoutEffect(fitComposer);
  // Restore the caret as soon as the picked text is committed, before the next keystroke.
  useLayoutEffect(() => {
    const caret = pickedCaret.current;
    if (caret === null) return;
    pickedCaret.current = null;
    input.current?.focus();
    input.current?.setSelectionRange(caret, caret);
  });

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
    const next = withMention(text, mention, mentionName(member, room.members));
    pickedCaret.current = next.caret;
    writeRoomDraft(room.id, next.text, { start: mention.start, token: next.text.slice(mention.start, next.caret - 1), id: member.id });
    setMention(null);
  };
  const send = () => {
    const message = text.trim();
    if (!message || !client) return;
    setMention(null);
    input.current?.focus();
    void postMessage(room.id, message);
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
    if (!event.repeat) send();
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  const speaker = room.members.find(({ id }) => id === room.speakerId);
  return (
    <form className={cx("composer", text.trim() && "has-text")} id="composer" data-mode="idle" onSubmit={onSubmit}>
      <textarea
        id="composer-input"
        ref={input}
        rows={1}
        spellCheck={spelling}
        wrap={wordWrap ? "soft" : "off"}
        aria-label="Message the room"
        placeholder={speaker ? `Message ${memberLabel(speaker, room.members)}, or @ another Bot` : room.replyMode !== "auto" && room.speakerId === null ? "Message every Bot, or @ one" : "Message the room or @ a Bot"}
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
      {found.length > 0 && <Mentions members={room.members} found={found} chosen={at} pick={pick} />}
      <span className="composer-swap">
        <button type="submit" className="composer-button is-fill send-button" aria-label="Send" disabled={!text.trim()}>
          <Icon name="arrowUp" size={16} />
        </button>
      </span>
    </form>
  );
}

export function RoomPane({ bot }: { bot: Bot }) {
  usePolling(refreshRoom, POLL_MS);
  const room = useTeam((team) => team.room);
  const items = useMemo(() => {
    // Render selected IDs as the same readable names the composer shows, including in reply excerpts.
    const members = room?.members ?? [];
    const labels = new Map(members.map((member) => [member.id, mentionName(member, members)]));
    const messages = (room?.messages ?? []).map((message) => message.kind !== "user" ? message : {
      ...message,
      text: message.text.replace(/(?<![\p{L}\p{N}_.@])@([\w-]+)(?![\p{L}\p{N}_])/gu, (token, id: string) => labels.has(id) ? "@" + labels.get(id) : token),
    });
    const requests = new Map(messages.filter(({ kind }) => kind === "user").map(({ id, text }) => [id, text]));
    return messages.map((message) => {
      const item = itemOf(message);
      const request = message.requestId && requests.get(message.requestId);
      if (!request) return item;
      const excerpt = request.length > 160 ? request.slice(0, 159) + "…" : request;
      return item.kind === "note" ? { ...item, label: `${item.label} (${excerpt})` } : { ...item, replyTo: excerpt };
    });
  }, [room?.messages, room?.members]);
  const matches = useMatches(items);
  const working = room ? workingLine(room.members) : "";
  useScrolling({ botId: room?.id ?? "", items, ready: room !== null, status: undefined, dockKey: `${room?.routing ?? false} ${working} ${room?.approvals.length ?? 0} ${room?.cards?.length ?? 0} ${room?.subagents.length ?? 0} ${room?.gathers?.length ?? 0}` });
  const fill = useFill(bot);
  return (
    <main className="chat room-pane" id="chat" style={fill}>
      <Head room={room} />
      <Find matches={matches} />
      <div className="chat-scroll" id={SCROLLER_ID} tabIndex={-1}>
        <div className="chat-column" id="messages" role="log" aria-live="off" aria-label="Room conversation">
          {room ? <Timeline room={room} items={items} /> : <Loading label="Opening the room" bot={bot} />}
        </div>
      </div>
      {room && (
        <div className="dock" id="dock">
          <Outbox room={room} />
          <Working room={room} />
          <WorkerPills workers={room.subagents} onChange={refreshRoom} />
          <RoomComposer room={room} key={room.id} />
        </div>
      )}
    </main>
  );
}

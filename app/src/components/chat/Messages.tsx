import { Fragment, type ReactNode, memo, startTransition, useEffect, useMemo, useState, type MouseEvent } from "react";
import { splitMessage } from "../../core/attachments/files";
import { botDesign, mayHoldBotDesign } from "../../core/bot-design";
import { isInterviewLine } from "../../core/interview";
import { mayContainUrl, vouchedUrls } from "../../core/links";
import { splitEvent } from "../../core/triggers/fence";
import { hasChatCard, messageReceipt, timeLabel } from "../../core/text";
import type { Item, NoteItem, TextItem, ToolItem } from "../../core/types";
import { cx } from "../../lib/cx";
import { useCapture } from "../../ui/capture";
import { build } from "../../ui/build";
import { core, native, useWorld } from "../../ui/session";
import { artifactKind } from "./artifact";
import { openArtifact } from "./ArtifactPanel";
import { Avatar, type AvatarProps } from "../Avatar";
import { DraftSendCard } from "../cards/draft-send/DraftSendCard";
import { openBotReview } from "../dialogs/bot-dialogs";
import { Icon } from "../Icon";
import { markdown } from "../markdown";
import { SentFiles } from "./AttachmentViews";
import { QuestionCardView } from "../question-card/QuestionCardView";
import { ApprovalCard, ClarificationCard, DraftCard, FileCards, ImageRow, QuestionCard, ToolCard } from "./cards";
import { LinkCards, VouchedUrls } from "./LinkCards";
import { PageCard } from "../pages/PageCard";
import { closePage } from "../pages/state";
import { openMessageMenu, openReactMenu, replyTo } from "./menus";
import { VaultFormCard } from "../cards/vault-form/VaultFormCard";
import { CatchUpCard, MeetingCard } from "../recordings/MeetingCard";
import { useComments } from "../reminders/Reminders";
import { CallLine } from "./CallLine";
import { AccessCard } from "./AccessCard";
import { RoutineLine } from "./RoutineLine";
import { SharedLine } from "./SharedLine";
import { canReply } from "./resend";
import { ReplyActions } from "./ReplyActions";

const SIMULATED: NoteItem = { id: "simulated", kind: "note", label: "Simulated conversation. No model is connected." };

function sideOf(item: Item): "center" | "user" | "bot" {
  switch (item.kind) {
    case "time":
    case "note":
    case "event":
      return "center";
    case "text":
    case "files":
    case "images":
      return item.from;
    case "question":
    case "tool":
    case "approval":
    case "draft":
    case "meeting":
      return "bot";
    default:
      return item satisfies never;
  }
}

const isFlat = ({ kind }: Item) => kind === "text" || kind === "images" || kind === "files";

function gapBefore(item: Item, prev: Item | undefined) {
  if (!prev) return "none";
  if (item.kind === "time") return "time";
  const side = sideOf(item);
  const above = sideOf(prev);
  if (side === "center" || above === "center") return "center";
  if (side !== above) return "turn";
  const signed = item.kind === "text" && item.author;
  return isFlat(item) && isFlat(prev) && !signed ? "tight" : "stack";
}

/** More than one screen of messages. */
const PART = 40;
let isFirstChat = true;

/** The first chat of a launch shows its newest messages, and then draws the older ones in parts, so that typing never waits for all of them. */
function useDrawn(count: number) {
  const [drawn, setDrawn] = useState(isFirstChat ? PART : Infinity);
  const isWhole = drawn >= count;
  useEffect(() => {
    isFirstChat = false;
    if (drawn === Infinity) return undefined;
    const next = setTimeout(() => startTransition(() => setDrawn(isWhole ? Infinity : drawn + PART)));
    return () => clearTimeout(next);
  }, [drawn, isWhole]);
  return drawn;
}

const BULK_LOAD_THRESHOLD = 4;

export const Messages = memo(function Messages({ botId, items, after }: {
  botId: string;
  items: readonly Item[];
  after?: { itemId: string; content: ReactNode } | undefined;
}) {
  const bot = useWorld((world) => world.bots.find(({ id }) => id === botId));
  const avatarBot = useMemo<AvatarProps["bot"] | undefined>(
    () => (bot ? { id: bot.id, shape: bot.shape, color: bot.color, ...(bot.photo !== undefined && { photo: bot.photo }), ...(bot.templateId !== undefined && { templateId: bot.templateId }) } : undefined),
    [bot?.id, bot?.shape, bot?.color, bot?.photo, bot?.templateId],
  );
  const comments = useComments(botId, items);
  const quiet = useCapture((capture) => capture.quiet);
  const [known] = useState(() => new Set([SIMULATED.id, ...items.map(({ id }) => id)]));
  const [prevCount, setPrevCount] = useState(items.length);
  if (items.length !== prevCount) {
    if (items.length - prevCount > BULK_LOAD_THRESHOLD) {
      for (const item of items) known.add(item.id);
    }
    setPrevCount(items.length);
  }
  // Filter before computing gaps, but keep the full evidence for link previews.
  const shown = useMemo(() => {
    // agentd reports on a call again after a retry. The newest card says all of it.
    const reports = new Map(items.flatMap((item) => (item.kind === "meeting" && item.catchUp === undefined ? [[item.meeting, item.id] as const] : [])));
    return items.filter((item) => {
      if (item.kind === "meeting") return item.catchUp !== undefined || reports.get(item.meeting) === item.id;
      if (item.kind === "tool") return hasChatCard(item) || item.shared || messageReceipt(item);
      return item.kind !== "approval" || hasChatCard(item);
    });
  }, [items]);
  const list = useMemo(() => (build.simulated && !quiet ? [SIMULATED, ...shown] : shown), [shown, quiet]);
  const drawn = useDrawn(list.length);
  const start = Math.max(0, list.length - drawn);
  // Once the user has written again, an earlier failure is history.
  const lastAsked = useMemo(() => list.findLastIndex((item) => item.kind === "text" && item.from === "user"), [list]);
  const evidence = useMemo(() => vouchedUrls(items), [items]);
  const [vouched, setVouched] = useState(evidence);
  if (evidence !== vouched && (evidence.size !== vouched.size || ![...evidence].every((url) => vouched.has(url)))) {
    setVouched(evidence);
  }
  return (
    <VouchedUrls value={vouched}>
      {list.slice(start).map((item, i) => (
        <Fragment key={item.id}>
          <Entry item={item} gap={gapBefore(item, list[start + i - 1])} isNew={!known.has(item.id)} isPast={start + i < lastAsked} botId={botId} avatarBot={avatarBot} />
          {comments.beside.get(item.id)}
          {after?.itemId === item.id && after.content}
        </Fragment>
      ))}
      {comments.due}
    </VouchedUrls>
  );
});

interface EntryProps {
  item: Item;
  gap: string;
  isNew: boolean;
  isPast: boolean;
  botId: string;
  avatarBot: AvatarProps["bot"] | undefined;
}

const Entry = memo(function Entry({ item, gap, isNew, isPast, botId, avatarBot }: EntryProps) {
  const frame = { "data-gap": gap, "data-key": item.id };
  const entering = isNew && "is-new";
  switch (item.kind) {
    case "time":
      return <div className={cx("msg-time", entering)} {...frame}>{timeLabel(item)}</div>;
    case "note":
      if (item.failure && !isPast) return <article className={cx("msg from-bot", entering)} {...frame}><div className="msg-body"><AccessCard failure={item.failure} botId={botId} /></div></article>;
      return <div className={cx("msg-note", entering)} {...frame}>{item.label}</div>;
    case "event":
      if (item.callId) return <CallLine item={item} callId={item.callId} botId={botId} className={cx("msg-event", entering)} {...frame} />;
      if (item.routine) return <RoutineLine item={item} routine={item.routine} botId={botId} className={cx("msg-event", entering)} {...frame} />;
      return (
        <div className={cx("msg-event", entering)} {...frame}>
          {item.lead} <Icon name={item.icon} size={13} /> <span>{item.detail}</span>
        </div>
      );
  }

  if (item.kind === "tool" && item.blocked) return <div className={cx("msg-note", entering)} {...frame}>{item.title}</div>;
  if (item.kind === "tool" && item.shared) return <SharedLine shared={item.shared} botId={botId} className={cx("msg-note msg-shared", entering)} {...frame} />;
  if (item.kind === "tool" && item.teammateMessage) {
    return (
      <div className="msg-handoff" {...frame}>
        <Icon name="people" size={14} />
        <Handoff item={item} />
      </div>
    );
  }

  if (item.kind === "text" && item.id.startsWith("draft:")) {
    return (
      <article className="msg from-bot" data-kind="text" {...frame}>
        <div className="msg-body"><div className="bubble" style={{ whiteSpace: "pre-wrap" }}>{item.md}</div></div>
      </article>
    );
  }
  const reaction = item.kind === "text" && item.reaction;
  // Estimate only short history rows. A late resize can move a Find result or a click target.
  const simple = !isNew && item.kind === "text" && !reaction && !item.replyTo && !item.author &&
    item.md.length <= 100 && !item.md.includes("\n") && !mayContainUrl(item.md);
  const isInterview = isInterviewLine(item);
  const onContextMenu = (event: MouseEvent) => {
    if (isInterview || String(getSelection()).trim()) return;
    event.preventDefault();
    openMessageMenu({ x: event.clientX, y: event.clientY }, botId, item);
  };
  return (
    <article
      className={cx(`msg from-${sideOf(item)}`, entering, simple && "is-simple")}
      data-kind={item.kind}
      data-id={item.id}
      tabIndex={-1}
      {...frame}
      onContextMenu={onContextMenu}
    >
      <div className="msg-body">
        {item.kind === "text" && item.from === "bot" && !item.author && gap !== "tight" && avatarBot && (
          <span className="reply-avatar"><Avatar bot={avatarBot} size="var(--reply-size)" still /></span>
        )}
        <Content item={item} botId={botId} />
        {reaction && (
          <button
            className="reaction"
            data-action="remove-reaction"
            aria-label={`Reaction ${reaction}`}
            onClick={() => core.react({ botId, itemId: item.id, emoji: null })}
          >
            {reaction}
          </button>
        )}
      </div>
      {!isInterview && <MessageActions item={item} botId={botId} />}
    </article>
  );
});

function Handoff({ item }: { item: ToolItem }) {
  const name = useWorld((world) => world.bots.find(({ id }) => id === item.teammateMessage?.to)?.name);
  return <span>{messageReceipt(item, name)}</span>;
}

type Said = Exclude<Item, { kind: "time" | "note" | "event" }>;

function MessageActions({ item, botId }: { item: Said; botId: string }) {
  return (
    <div className="msg-actions">
      <button data-action="react-menu" aria-label="Add reaction" onClick={({ currentTarget }) => openReactMenu(currentTarget, botId, item.id)} />
      {canReply(item, !!native) && <button data-action="reply" aria-label="Reply" onClick={() => replyTo(item.id)} />}
      {item.kind === "text" && item.from === "bot" && <ReplyActions item={item} />}
      <button
        data-action="message-menu"
        aria-label="More"
        aria-haspopup="menu"
        onClick={({ currentTarget }) => openMessageMenu(currentTarget, botId, item)}
      />
    </div>
  );
}

export function Content({ item, botId }: { item: Said; botId: string }) {
  switch (item.kind) {
    case "text":
      return item.clarification ? <ClarificationCard botId={botId} id={item.id} {...item.clarification} /> : <Bubble item={item} />;
    case "question":
      return item.card ? <QuestionCardView card={item.card} botId={botId} /> : <QuestionCard item={item} botId={botId} />;
    case "tool":
      if (item.pageCall?.page) return <PageCard call={item.pageCall} page={item.pageCall.page} botId={botId} />;
      return item.draftCardId ? <DraftSendCard id={item.draftCardId} fallback={<span className="msg-note">Message draft</span>} /> : <ToolCard item={item} botId={botId} />;
    case "approval":
      if (item.vaultForm) return <VaultFormCard item={item} form={item.vaultForm} botId={botId} />;
      return <ApprovalCard item={item} botId={botId} />;
    case "draft":
      return <DraftCard item={item} botId={botId} />;
    case "files":
      return <FileCards item={item} />;
    case "images":
      return <ImageRow item={item} />;
    case "meeting":
      return item.catchUp === undefined ? <MeetingCard id={item.meeting} botId={botId} /> : <CatchUpCard id={item.meeting} catchUp={item.catchUp} />;
    default:
      return item satisfies never;
  }
}

function previewCode({ target }: MouseEvent) {
  const button = target instanceof Element ? target.closest<HTMLElement>('[data-action="preview-code"]') : null;
  const kind = artifactKind(button?.dataset.kind ?? "");
  if (!button || !kind) return;
  closePage();
  openArtifact({ kind, code: button.closest(".code")?.querySelector("code")?.textContent ?? "" });
}

function Byline({ authorId }: { authorId: string }) {
  const author = useWorld((world) => world.bots.find(({ id }) => id === authorId));
  return author && (
    <span className="byline">
      <Avatar bot={author} size="18px" still />
      {author.name}
    </span>
  );
}

function Bubble({ item }: { item: TextItem }) {
  const design = item.from === "bot" && mayHoldBotDesign(item.md) && botDesign(item.md);
  const { text: said, files } = item.from === "user" ? splitMessage(item.md) : { text: item.md, files: [] };
  const { text, event } = item.from === "user" ? splitEvent(said) : { text: said, event: null };
  return (
    <>
      {item.author !== undefined && <Byline authorId={item.author} />}
      {item.replyTo && <span className="quote">{item.replyTo}</span>}
      {text && <div className="bubble" onClick={previewCode} dangerouslySetInnerHTML={{ __html: markdown(text) }} />}
      {design && <button className="pill is-solid" aria-label={`Review bot: ${design.name}`} onClick={() => openBotReview(design)}>Review bot</button>}
      {event !== null && <pre className="event-payload" tabIndex={0} aria-label="The event, as it arrived">{event}</pre>}
      {files.length > 0 && <SentFiles files={files} />}
      {item.from === "bot" && mayContainUrl(item.md) && <LinkCards md={item.md} />}
    </>
  );
}

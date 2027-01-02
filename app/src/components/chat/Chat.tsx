import type { MouseEvent } from "react";
import type { Bot, Item } from "../../core/types";
import { firstLine } from "../../core/text";
import { useBodyAttr } from "../../lib/body-attr";
import { cx } from "../../lib/cx";
import { paths, type IconName } from "../../lib/icon-paths";
import type { ShownOffer } from "../../native/routine-suggestions";
import { copyText } from "../../ui/actions";
import { useChatItems } from "../../ui/interview";
import { patchReply, useLayout, useStatus, useView, useWorld, view } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { FollowUpNotice } from "../cards/draft-send/DraftSendCard";
import { Icon } from "../Icon";
import { Loading } from "../Loading";
import { useCallPlace } from "../overlays/call-stage";
import { RoomPane } from "../multi-agent/RoomPane";
import { useTeam } from "../multi-agent/state";
import { Workers } from "../multi-agent/Workers";
import { SetupBars, useSetup } from "../onboarding/SetupBars";
import { Starters } from "../onboarding/Starters";
import { RoutineSetup } from "../routines/RoutineSetup";
import { RoutineHealthNotice } from "../routines/Routines";
import { RoutineSuggestion, useChatRoutineOffer } from "../routines/suggestions/Suggestion";
import { closePage, useViewer } from "../pages/state";
import { Composer, type ComposerMode } from "./Composer";
import { Find } from "./Find";
import { Head } from "./Head";
import { Messages } from "./Messages";
import { useReading } from "./reading";
import { SCROLLER_ID, useScrolling } from "./scrolling";
import { StatusLine } from "./StatusLine";
import { useMatches } from "./use-matches";

export function useFill(bot: Bot) {
  const accent = useView((v) => v.prefs.accent);
  const color = accent === "Bot color" ? bot.color : accent.toLowerCase();
  return color === "white"
    ? cssVars({ "--fill": "var(--user-default)", "--fill-text": "var(--user-default-text)" })
    : cssVars({ "--fill": `var(--bot-${color}-fill)`, "--fill-text": "#fff" });
}

function copyCode({ target }: MouseEvent) {
  if (!(target instanceof Element) || !target.closest('[data-action="copy-code"]')) return;
  void copyText(target.closest(".code")?.querySelector("code")?.textContent ?? "", "Copied code");
}

function actionMask(name: IconName) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const actionMasks = cssVars({
  "--action-react": actionMask("smile"),
  "--action-reply": actionMask("reply"),
  "--action-copy": actionMask("copy"),
  "--action-play": actionMask("play"),
  "--action-stop": actionMask("stop"),
  "--action-more": actionMask("more"),
});

export function Transcript({ bot, items, offer, inert, showEmpty }: { bot: Bot; items: readonly Item[]; offer?: ShownOffer | null; inert?: boolean; showEmpty?: boolean }) {
  const ready = useWorld((world) => world.conversations[bot.id]?.phase === "ready");
  return (
    <div className="chat-scroll" id={SCROLLER_ID} tabIndex={-1} inert={inert}>
      <div className="chat-column" id="messages" style={actionMasks} role="log" aria-live="off" aria-label="Conversation" onClick={copyCode}>
        {ready ? <Messages botId={bot.id} items={items} key={bot.id}
          after={offer ? { itemId: offer.replyId, content: <RoutineSuggestion shown={offer} /> } : undefined}
        /> : <Loading label="Loading conversation" bot={bot} />}
        {ready && showEmpty && !items.length && (
          <div className="chat-empty">
            <Avatar bot={bot} size="58px" />
            <strong>{bot.name}</strong>
            Send a message or attach a file to start.
          </div>
        )}
        {ready && <RoutineSetup botId={bot.id} />}
      </div>
    </div>
  );
}

function BotChat({ bot }: { bot: Bot }) {
  useBodyAttr("data-bot-chat", true);
  const fill = useFill(bot);
  const { narrow, detailsOpen } = useLayout();
  const accent = useView((v) => v.prefs.accent);
  const items = useChatItems(bot.id);
  const offer = useChatRoutineOffer(bot.id);
  const ready = useWorld((world) => world.conversations[bot.id]?.phase === "ready");
  const status = useStatus(bot.id);
  const mode = useView((v): ComposerMode => (v.recording ? "dictate" : "idle"));
  const replyId = useView((v) => v.replyTargets[bot.id]);
  const target = items.find(({ id }) => id === replyId);
  const setup = useSetup(bot);
  const { isStage } = useCallPlace();
  const { id: pageId } = useViewer();
  const lastReply = pageId && items.findLast((item) => item.kind === "text" && item.from === "bot");
  const excerpt = lastReply ? firstLine(lastReply) : "";

  useScrolling({ botId: bot.id, items, ready, status, dockKey: `${mode} ${target?.id} ${setup.noProvider} ${setup.question !== null} ${offer?.offer.id}`, rememberPosition: true });
  const matches = useMatches(items);
  useReading();

  return (
    <main className={cx("chat bot-chat", mode === "dictate" && "is-dictating")} id="chat" inert={narrow && detailsOpen} data-accent={accent} style={fill}>
      <Head bot={bot} inert={isStage} />
      <Find matches={matches} />
      <Transcript bot={bot} items={items} offer={offer} inert={isStage} showEmpty={!setup.noProvider && !setup.question && !bot.routines.length} />
      <div className="dock" id="dock">
        {pageId && (
          <button className="page-return" onClick={closePage} aria-label="Return to chat">
            <Avatar bot={bot} size="22px" />
            <span className="page-reply">{excerpt && !excerpt.startsWith("{") ? excerpt : "Return to chat"}</span>
            <Icon name="chevronUp" size={16} />
          </button>
        )}
        <RoutineHealthNotice bot={bot} />
        {!bot.shared && ready && <div className="gmail-notices" role="status">
          {items.map(item => item.kind === "tool" && item.draftCardId && <FollowUpNotice key={item.id} id={item.draftCardId} item={item.id} />)}
        </div>}
        <Workers botId={bot.id} />
        <StatusLine bot={bot} />
        <SetupBars {...setup} />
        <Starters bot={bot} noProvider={setup.noProvider} />
        <div className="reply-bar" id="reply-bar" hidden={!target}>
          {target && (
            <>
              <Icon name="reply" size={14} />
              <span>{firstLine(target)}</span>
              <button data-action="reply-cancel" aria-label="Cancel reply" onClick={() => view.set(patchReply(bot.id))}>
                <Icon name="close" size={13} />
              </button>
            </>
          )}
        </div>
        <Composer key={bot.id} bot={bot} mode={mode} />
      </div>
    </main>
  );
}

/** A room takes the place of the chat until somebody opens a Bot. */
export const Chat = ({ bot }: { bot: Bot }) => (useTeam((team) => team.open) === null ? <BotChat bot={bot} /> : <RoomPane bot={bot} />);

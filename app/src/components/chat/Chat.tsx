import type { MouseEvent } from "react";
import type { Bot } from "../../core/types";
import { firstLine } from "../../core/text";
import { copyText } from "../../ui/actions";
import { useItems, useStatus, useView, useWorld, view } from "../../ui/session";
import { cssVars } from "../Avatar";
import { Icon } from "../Icon";
import { Loading } from "../Loading";
import { Composer, type ComposerMode } from "./Composer";
import { Find } from "./Find";
import { Head } from "./Head";
import { Messages } from "./Messages";
import { useReading } from "./reading";
import { SCROLLER_ID, useScrolling } from "./scrolling";
import { StatusLine } from "./StatusLine";
import { useMatches } from "./use-matches";

function useFill(bot: Bot) {
  const accent = useView((v) => v.prefs.accent);
  const color = accent === "Bot color" ? bot.color : accent.toLowerCase();
  return color === "white"
    ? cssVars({ "--fill": "var(--user-default)", "--fill-text": "var(--user-default-text)" })
    : cssVars({ "--fill": `var(--bot-${color}-fill)`, "--fill-text": "#fff" });
}

/** One handler for every code block, because their markup comes from `markdown`. */
function copyCode({ target }: MouseEvent) {
  if (!(target instanceof Element) || !target.closest('[data-action="copy-code"]')) return;
  void copyText(target.closest(".code")?.querySelector("code")?.textContent ?? "", "Copied code");
}

export function Chat({ bot }: { bot: Bot }) {
  const fill = useFill(bot);
  const items = useItems(bot.id);
  const ready = useWorld((world) => world.conversations[bot.id]?.phase === "ready");
  const status = useStatus(bot.id);
  const mode = useView((v): ComposerMode => (v.voiceChat ? "voice" : v.recording ? "dictate" : "idle"));
  const replyId = useView((v) => v.replyTo);
  const target = items.find(({ id }) => id === replyId);

  /* Scrolling comes before the search, so a match that is opened together with a Bot wins over the jump to the end. */
  useScrolling({ botId: bot.id, items, ready, status, dock: `${mode} ${target?.id}` });
  const matches = useMatches(items);
  useReading();

  return (
    <main className="chat" id="chat" style={fill}>
      <Head bot={bot} />
      <Find matches={matches} />
      <div className="chat-scroll" id={SCROLLER_ID} tabIndex={-1}>
        <div className="chat-column" id="messages" role="log" aria-label="Conversation" onClick={copyCode}>
          {ready ? <Messages botId={bot.id} items={items} key={bot.id} /> : <Loading label="Loading conversation" bot={bot} />}
        </div>
      </div>
      <div className="dock" id="dock">
        <StatusLine bot={bot} />
        <div className="reply-bar" id="reply-bar" hidden={!target}>
          {target && (
            <>
              <Icon name="reply" size={14} />
              <span>{firstLine(target)}</span>
              <button data-action="reply-cancel" aria-label="Cancel reply" onClick={() => view.set({ replyTo: null })}>
                <Icon name="close" size={13} />
              </button>
            </>
          )}
        </div>
        <Composer bot={bot} mode={mode} />
      </div>
    </main>
  );
}

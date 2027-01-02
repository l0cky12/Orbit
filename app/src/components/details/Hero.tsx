import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { Bot } from "../../core/types";
import { core, useMood, useStatus } from "../../ui/session";
import { Avatar } from "../Avatar";
import { openBotSettings } from "../bot-settings/BotSettings";
import { openEditAvatar } from "../dialogs/bot-dialogs";
import { openShare } from "../dialogs/share";
import { Icon } from "../Icon";

function saveName(el: HTMLElement, bot: Bot) {
  const name = el.textContent.trim() || bot.name;
  el.textContent = name;
  el.scrollLeft = 0;
  if (name !== bot.name) core.updateBot({ botId: bot.id, patch: { name } });
}

function finishEdit(event: KeyboardEvent<HTMLElement>, bot: Bot) {
  if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
  if (event.key === "Escape") event.currentTarget.textContent = bot.name;
  event.preventDefault();
  event.currentTarget.blur();
}

export function Hero({ bot }: { bot: Bot }) {
  const mood = useMood(bot);
  const status = useStatus(bot.id);
  const name = useRef<HTMLHeadingElement>(null);
  const latest = useRef(bot);
  useLayoutEffect(() => {
    latest.current = bot;
  }, [bot]);
  useLayoutEffect(() => {
    const el = name.current;
    return () => {
      if (el && el === document.activeElement) saveName(el, latest.current);
    };
  }, []);
  return (
    <section className="hero" id="hero">
      <button
        className="hero-face avatar-host"
        data-action="edit-avatar"
        aria-label="Change avatar"
        onClick={() => openEditAvatar(bot.id)}
      >
        <Avatar bot={bot} size="var(--details-avatar)" state={mood} track />
      </button>
      {/* The browser owns the text during an edit. React writes it only when the saved name changes. */}
      <h2
        ref={name}
        title={bot.name}
        dir="auto"
        className="hero-name"
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck={false}
        role="textbox"
        aria-label="Bot name"
        data-input="name"
        onKeyDown={(event) => finishEdit(event, bot)}
        onBlur={(event) => saveName(event.currentTarget, bot)}
      >
        {bot.name}
      </h2>
      <p className="hero-status">{status?.label ?? (bot.resting ? "Resting" : "Ready")}</p>
      {bot.about && (
        <button className="about" id="about" data-action="edit-about" onClick={() => openBotSettings(bot, "profile")}>{bot.about}</button>
      )}
      <div className="hero-actions">
        <button className="pill" data-action="manage" aria-label="Edit Bot" onClick={() => openBotSettings(bot)}>
          <Icon name="edit" size={15} />Edit
        </button>
        <button className="pill" data-action="share" aria-label="Share this chat" onClick={openShare}>
          <Icon name="share" size={15} />Share
        </button>
      </div>
    </section>
  );
}

import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { Bot } from "../../core/types";
import { core, useMood } from "../../ui/session";
import { Avatar } from "../Avatar";
import { openEditAvatar } from "../dialogs/bot-dialogs";

function saveName(el: HTMLElement, bot: Bot) {
  const name = el.textContent.trim() || bot.name;
  el.textContent = name;
  el.scrollLeft = 0;
  if (name !== bot.name) core.updateBot({ botId: bot.id, patch: { name } });
}

function commitOnEnter(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.currentTarget.blur();
}

/** Needs the Bot's id as its key, so that a name being edited never ends up on another Bot. */
export function Hero({ bot }: { bot: Bot }) {
  const mood = useMood(bot);
  const name = useRef<HTMLHeadingElement>(null);
  const latest = useRef(bot);
  useLayoutEffect(() => {
    latest.current = bot;
  }, [bot]);
  /* A shortcut can select another Bot during an edit. The field then goes away without a blur event. */
  useLayoutEffect(() => {
    const el = name.current;
    return () => {
      if (el && el === document.activeElement) saveName(el, latest.current);
    };
  }, []);
  return (
    <>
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
        className="hero-name"
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck={false}
        role="textbox"
        aria-label="Bot name"
        data-input="name"
        onKeyDown={commitOnEnter}
        onBlur={(event) => saveName(event.currentTarget, bot)}
      >
        {bot.name}
      </h2>
    </>
  );
}

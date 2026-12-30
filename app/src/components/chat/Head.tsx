import { useEffect, useState } from "react";
import { isNearEnd, scroller } from "./scrolling";
import type { Bot } from "../../core/types";
import { openFind, toggleDetails, toggleSidebar } from "../../ui/actions";
import { useLayout, useStatus } from "../../ui/session";
import { Avatar } from "../Avatar";
import { openShare } from "../dialogs/share";
import { Icon } from "../Icon";
import { MeetingButton } from "../meetings/Meetings";

function JumpToLatest() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = scroller();
    if (!el) return;
    const sync = () => setVisible(!isNearEnd(el));
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", sync);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", sync);
    };
  }, []);

  return (
    <button hidden={!visible} className="jump-latest" aria-label="Jump to latest" onClick={() => {
      const el = scroller();
      if (el) {
        el.scrollTop = el.scrollHeight;
        el.focus({ preventScroll: true });
      }
    }}>
      <Icon name="chevronDown" size={18} />
    </button>
  );
}

export function Head({ bot, inert }: { bot: Bot; inert: boolean }) {
  const status = useStatus(bot.id);
  const { detailsOpen, sidebarOpen } = useLayout();
  return (
    <header className="chat-head" inert={inert}>
      <button
        className="round menu-button"
        id="menu-button"
        data-action="open-drawer"
        aria-label="Show Bots"
        aria-expanded={sidebarOpen}
        aria-controls="sidebar"
        onClick={toggleSidebar}
      >
        <Icon name="columns" size={18} />
      </button>
      <MeetingButton bot={bot} />
      <JumpToLatest />
      <button
        className="identity avatar-host"
        id="identity"
        data-action="toggle-details"
        aria-expanded={detailsOpen}
        aria-label={`${bot.name}, ${detailsOpen ? "hide" : "show"} details`}
        onClick={toggleDetails}
      >
        <Avatar bot={bot} size="var(--identity-avatar)" key={bot.id} />
        <span className="identity-name" title={bot.name}>{bot.name}</span>
        <span className="identity-status" title={status?.label ?? (bot.resting ? "Resting" : "Ready")} />
        {bot.shared && <Icon name="people" size={14} />}
        <span className="identity-more"><Icon name="chevronRight" size={12} /></span>
      </button>
      <div className="chat-tools">
        <button aria-label="Find in chat" title="Find in chat" onClick={() => openFind("")}>
          <Icon name="search" size={17} />
        </button>
        <button className="share" data-action="share" aria-label="Share" title="Share" onClick={() => openShare()}>
          <Icon name="share" size={18} />
        </button>
      </div>
    </header>
  );
}

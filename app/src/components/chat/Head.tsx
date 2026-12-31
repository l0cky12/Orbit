import type { Bot } from "../../core/types";
import { toggleDetails, toggleSidebar } from "../../ui/actions";
import { useLayout } from "../../ui/session";
import { Avatar } from "../Avatar";
import { openShare } from "../dialogs/share";
import { Icon } from "../Icon";
import { MeetingButton } from "../meetings/Meetings";
import { RecordingBar } from "../recordings/RecordingBar";

export function Head({ bot, inert }: { bot: Bot; inert: boolean }) {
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
      <button
        className="identity avatar-host"
        id="identity"
        data-action="toggle-details"
        aria-expanded={detailsOpen}
        aria-label={`${bot.name}, ${detailsOpen ? "hide" : "show"} details`}
        onClick={toggleDetails}
      >
        <Avatar bot={bot} size="var(--identity-avatar)" key={bot.id} />
        <span className="identity-name">{bot.name}</span>
        {bot.shared && <Icon name="people" size={14} />}
        <span className="identity-more"><Icon name="chevronRight" size={12} /></span>
      </button>
      <MeetingButton bot={bot} />
      <button className="pill share" data-action="share" onClick={() => openShare()}>Share</button>
      <RecordingBar />
    </header>
  );
}

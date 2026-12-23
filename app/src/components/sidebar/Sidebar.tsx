import type { MouseEvent } from "react";
import { account } from "../../core/sample";
import type { Bot } from "../../core/types";
import { selectBot } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { core, useCurrentBot, useMood, useStatus, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { openApps } from "../dialogs/apps";
import { openCreateBot } from "../dialogs/bot-dialogs";
import { openPalette } from "../dialogs/palette";
import { Icon } from "../Icon";
import { openAccountMenu, openBotMenu } from "./menus";

interface EntryProps {
  bot: Bot;
  selected: boolean;
}

function Pin({ bot, selected }: EntryProps) {
  const mood = useMood(bot);
  return (
    <button
      className="pin avatar-host"
      data-key={bot.id}
      data-action="select-bot"
      data-bot={bot.id}
      title={bot.name}
      aria-current={selected || undefined}
      onClick={() => selectBot(bot.id)}
    >
      <span className="pin-face">
        <Avatar bot={bot} size="var(--pin-size)" state={mood} track />
        {bot.primary && (
          <span className="badge-primary" title="Primary Bot">
            <Icon name="star" size={11} />
          </span>
        )}
        {bot.unread && <i className="unread" />}
      </span>
      <span className="pin-name">{bot.name}</span>
    </button>
  );
}

function Row({ bot, selected }: EntryProps) {
  const mood = useMood(bot);
  const status = useStatus(bot.id);
  return (
    <button
      className="row avatar-host"
      data-key={bot.id}
      data-action="select-bot"
      data-bot={bot.id}
      aria-current={selected || undefined}
      onClick={() => selectBot(bot.id)}
    >
      <span className="row-face">
        <Avatar bot={bot} size="var(--row-avatar)" state={mood} />
      </span>
      <span className="row-text">
        <span className="row-name">
          {bot.name}
          {bot.shared && <Icon name="people" size={14} />}
        </span>
        <span className="row-preview">
          {status ? <span className="shimmer">{status.label}</span> : bot.preview || "No messages yet"}
        </span>
      </span>
      {bot.unread && <i className="unread" aria-label="Unread" />}
    </button>
  );
}

const isPinned = (bot: Bot) => bot.primary || bot.pinned;

function openMenuAtPointer(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const id = event.target.closest("[data-bot]")?.getAttribute("data-bot");
  const bot = core.snapshot().bots.find((each) => each.id === id);
  if (!bot) return;
  event.preventDefault();
  openBotMenu({ x: event.clientX, y: event.clientY }, bot);
}

function Bots() {
  const visible = useWorld((world) => world.bots).filter((bot) => !bot.hidden);
  const selected = useCurrentBot()?.id;
  const roster = visible.filter((bot) => !isPinned(bot));
  return (
    <div className="sidebar-scroll" onContextMenu={openMenuAtPointer}>
      <div className="pinned" id="pinned">
        {visible.filter(isPinned).map((bot) => (
          <Pin key={bot.id} bot={bot} selected={bot.id === selected} />
        ))}
      </div>
      <nav className="roster" id="roster" aria-label="All Bots">
        {/* One flat list, so a Bot that moves to another section keeps its avatar. */}
        {roster.flatMap((bot, index) => [
          bot.section && bot.section !== roster[index - 1]?.section && (
            <h3 key={`section-${bot.id}`} className="roster-section" data-key={`section-${bot.section}`}>
              {bot.section}
            </h3>
          ),
          <Row key={bot.id} bot={bot} selected={bot.id === selected} />,
        ])}
      </nav>
    </div>
  );
}

export const Sidebar = () => (
  <>
    <div className="sidebar-top">
      <button className="round" data-action="open-palette" aria-label="Search" data-tip="Search  Ctrl K" onClick={openPalette}>
        <Icon name="search" size={18} />
      </button>
      <button className="round" data-action="create-bot" aria-label="Create Bot" data-tip="New Bot  Ctrl N" onClick={() => openCreateBot()}>
        <Icon name="plus" size={20} />
      </button>
    </div>
    <Bots />
    <div className="sidebar-foot">
      <button className="rail-button only-compact" data-action="create-bot" aria-label="Create Bot" onClick={() => openCreateBot()}>
        <Icon name="plus" size={20} />
      </button>
      <button className="rail-button only-compact" data-action="open-apps" aria-label="Connect apps" onClick={openApps}>
        <Icon name="apps" size={18} />
      </button>
      <button
        className="account"
        data-action="account-menu"
        aria-label={`Account menu, ${account.name}`}
        aria-haspopup="menu"
        onClick={(event) => openAccountMenu(event.currentTarget)}
      >
        <span>{account.initials}</span>
      </button>
      <button className="pill connect only-full" data-action="open-apps" onClick={openApps}>
        Connect apps
      </button>
      <button
        className="round update only-full"
        data-action="open-update"
        aria-label="Update ready"
        data-tip="Update ready"
        onClick={() => toast("Updates arrive with the packaged app")}
      >
        <Icon name="update" size={18} />
      </button>
    </div>
  </>
);

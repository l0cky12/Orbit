import { useEffect, useState, type MouseEvent } from "react";
import { emptyLayout, groupsOf, isPinned } from "../../core/arrangement";
import { account } from "../../core/sample";
import type { Bot } from "../../core/types";
import { selectBot, toggleSidebar } from "../../ui/actions";
import { keepSections, titleOf, toggleSection } from "../../ui/arrange";
import { build } from "../../ui/build";
import { toast } from "../../ui/overlay-state";
import { core, home, mode, useCurrentBot, useLayout, useMood, useStatus, useView, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { openApps } from "../dialogs/apps";
import { openCreateBot } from "../dialogs/bot-dialogs";
import { openPalette } from "../dialogs/palette";
import { openUpdates, useUpdateAvailable } from "../dialogs/updates";
import { Icon } from "../Icon";
import { RoomPolling, RoomRow } from "../multi-agent/Rooms";
import { roomsWork, team, useTeam } from "../multi-agent/state";
import { startDrag } from "./drag";
import { openAccountMenu, openBotMenu, openRoomMenu, openSectionMenu } from "./menus";

interface EntryProps {
  bot: Bot;
  selected: boolean;
}

// Observe the stationary buttons, not the floating avatars inside them.
let visibility: IntersectionObserver | undefined;

function observeAvatar(button: HTMLButtonElement | null) {
  if (!button || typeof IntersectionObserver === "undefined") return;
  const observer = (visibility ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting);
    }
  }));
  observer.observe(button);
  return () => observer.unobserve(button);
}

function Pin({ bot, selected }: EntryProps) {
  const mood = useMood(bot);
  return (
    <button
      className="pin avatar-host"
      ref={observeAvatar}
      data-key={bot.id}
      data-action="select-bot"
      data-bot={bot.id}
      title={bot.name}
      aria-label={bot.primary ? `${bot.name}, Default bot` : bot.name}
      aria-current={selected || undefined}
      onClick={() => selectBot(bot.id)}
    >
      <span className="pin-face">
        <Avatar bot={bot} size="var(--pin-size)" state={mood} track />
        {bot.primary && (
          <span className="badge-primary" title="Default bot">
            <Icon name="star" size={11} />
          </span>
        )}
      </span>
      <span className="pin-name">{bot.name}</span>
    </button>
  );
}

function Row({ bot, selected }: EntryProps) {
  const mood = useMood(bot);
  const status = useStatus(bot.id);
  // In a shared home, the row says which text only this device has.
  const draft = useView((v) => (home ? v.drafts[bot.id]?.trim() : "") ?? "");
  return (
    <button
      className="row avatar-host"
      ref={observeAvatar}
      data-key={bot.id}
      data-action="select-bot"
      data-bot={bot.id}
      title={bot.name}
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
          {status ? <span className="shimmer">{status.label}</span> : draft ? <><b className="row-draft">Draft on this device:</b> {draft}</> : bot.preview || "No messages yet"}
        </span>
      </span>
    </button>
  );
}

function openMenuAtPointer(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  event.preventDefault();
  const at = { x: event.clientX, y: event.clientY };
  const card = event.target.closest<HTMLElement>("[data-bot], [data-room], [data-section]");
  const bot = core.snapshot().bots.find(({ id }) => id === card?.dataset.bot);
  const room = team.get().rooms.find(({ id }) => id === card?.dataset.room);
  if (bot) openBotMenu(at, bot);
  else if (room) openRoomMenu(at, room);
  else openSectionMenu(at, card?.dataset.section);
}

function SectionHead({ name, open }: { name: string; open: boolean }) {
  return (
    <h3 className="roster-section" data-key={`section-${name}`} data-section={name}>
      <button data-action="toggle-section" aria-expanded={open} onClick={() => toggleSection(name)}>
        <Icon name="chevronRight" size={12} />
        <span>{titleOf(name)}</span>
      </button>
    </h3>
  );
}

function Archived({ bots, selected, compact }: { bots: readonly Bot[]; selected: string | undefined; compact: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="archived" id="archived" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary title={compact ? `Archived (${bots.length})` : undefined}>
        <Icon name="chevronRight" size={14} />
        <span>{compact ? "Archived" : `Archived (${bots.length})`}</span>
      </summary>
      {/* The keyboard shortcuts step through every row on the page, so closed rows must not be on it. */}
      {open && (
        <nav className="roster" aria-label="Archived Bots">
          {bots.map((bot) => (
            <Row key={bot.id} bot={bot} selected={bot.id === selected} />
          ))}
        </nav>
      )}
    </details>
  );
}

function Bots() {
  const bots = useWorld((world) => world.bots);
  const visible = bots.filter((bot) => !bot.hidden);
  const archived = bots.filter((bot) => bot.hidden);
  const currentBot = useCurrentBot();
  const { compact } = useLayout();
  const pinned = visible.filter(isPinned);
  const rooms = useTeam((value) => value.rooms);
  const openRoom = useTeam((value) => value.open);
  const selected = openRoom ? undefined : currentBot?.id;
  const layout = useView((v) => v.sidebar) ?? emptyLayout;
  const groups = groupsOf(bots, rooms.map(({ id }) => id), layout);
  useEffect(keepSections, [bots]);
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const roomById = new Map(rooms.map((room) => [room.id, room]));
  // The narrow rail has no room for the headings, so nothing is folded away there.
  const isOpen = (name: string) => compact || groups.length === 1 || !layout.collapsed.includes(name);
  return (
    <div className="sidebar-scroll" onContextMenu={openMenuAtPointer} onPointerDown={({ nativeEvent }) => startDrag(nativeEvent)}>
      {roomsWork() && <RoomPolling />}
      {pinned.length > 0 && <h3 className="pin-heading"><Icon name="pin" size={14} />Pinned</h3>}
      <div className="pinned" id="pinned" role="group" aria-label="Pinned bots">
        {pinned.map((bot) => (
          <Pin key={bot.id} bot={bot} selected={bot.id === selected} />
        ))}
      </div>
      <nav className="roster" id="roster" aria-label="All Bots">
        {groups.flatMap(({ name, entries }) => [
          groups.length > 1 && (
            <SectionHead key={`section-${name}`} name={name} open={isOpen(name)} />
          ),
          groups.length > 1 && entries.length === 0 && isOpen(name) && <p key={`empty-${name}`} className="roster-empty">Drag Bots or rooms here</p>,
          ...(isOpen(name) ? entries : []).map(({ kind, id }) => {
            const bot = kind === "bot" ? botById.get(id) : undefined;
            const room = kind === "room" ? roomById.get(id) : undefined;
            if (bot) return <Row key={id} bot={bot} selected={id === selected} />;
            return room && <RoomRow key={`room-${id}`} room={room} selected={id === openRoom} compact={compact} />;
          }),
        ])}
      </nav>
      {archived.length > 0 && <Archived bots={archived} selected={selected} compact={compact} />}
    </div>
  );
}

function Toggle() {
  const { compact } = useLayout();
  return (
    <button
      className="round sidebar-toggle"
      id="sidebar-toggle"
      data-action="toggle-sidebar"
      aria-label="Toggle sidebar"
      aria-expanded={!compact}
      aria-controls="sidebar"
      title={`${compact ? "Expand" : "Collapse"} sidebar  Ctrl B`}
      onClick={toggleSidebar}
    >
      <Icon name="columns" size={18} />
    </button>
  );
}

function UpdateButton() {
  const available = useUpdateAvailable();
  if (!build.simulated && !available) return null;
  const label = build.simulated ? "Updates" : "Update ready";
  return (
    <button
      className={build.simulated ? "round" : "round update"}
      data-action="open-update"
      aria-label={label}
      data-tip={label}
      data-tip-end=""
      onClick={build.simulated ? () => toast("Updates arrive with the packaged app") : openUpdates}
    >
      <Icon name="update" size={18} />
    </button>
  );
}

export const Sidebar = () => (
  <>
    <Toggle />
    <div className="sidebar-top">
      <strong className="sidebar-brand"><span className="skydocked-mark" aria-hidden="true" />Skydive</strong>
      <div className="only-full">
        <button className="round" data-action="open-palette" aria-label="Search" data-tip="Search  Ctrl K" data-tip-end="" onClick={openPalette}>
          <Icon name="search" size={18} />
          <span>Search</span><kbd>Ctrl K</kbd>
        </button>
        <button className="round" data-action="create-bot" aria-label="Create Bot" data-tip="New Bot  Ctrl N" data-tip-end="" onClick={() => openCreateBot()}>
          <Icon name="plus" size={20} />
        </button>
      </div>
      <button className="round only-compact" data-action="open-palette" aria-label="Search" onClick={openPalette}>
        <Icon name="search" size={18} />
      </button>
    </div>
    <Bots />
    <div className="sidebar-foot">
      <div className="only-compact">
        <button className="rail-button" data-action="create-bot" aria-label="Create Bot" onClick={() => openCreateBot()}>
          <Icon name="plus" size={20} />
        </button>
        <button className="rail-button" data-action="open-apps" aria-label="Apps" onClick={openApps}>
          <Icon name="apps" size={18} />
        </button>
      </div>
      <button
        className="account"
        data-action="account-menu"
        aria-label={`Account menu, ${mode.kind === "home" ? mode.account.email : account.name}`}
        aria-haspopup="menu"
        onClick={(event) => openAccountMenu(event.currentTarget)}
      >
        <span className="skydocked-mark" aria-hidden="true" />
        <span className="sidebar-account-name">{mode.kind === "home" ? mode.account.email : account.name}</span>
      </button>
      <div className="only-full">
        <button className="pill connect" data-action="open-apps" onClick={openApps}>
          Apps
        </button>
      </div>
      <UpdateButton />
    </div>
  </>
);

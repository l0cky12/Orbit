import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { emptyLayout, groupsOf, isPinned } from "../../core/arrangement";
import type { Bot, Mood } from "../../core/types";
import { calm } from "../../lib/calm";
import { useAccountName } from "../../ui/account";
import { selectBot, toggleSidebar } from "../../ui/actions";
import { keepSections, titleOf, toggleSection } from "../../ui/arrange";
import { core, useAskingBots, useAsks, useCurrentBot, useLayout, useMood, useStatus, useView, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { openPalette } from "../dialogs/palette";
import { useUpdateAvailable } from "../dialogs/updates";
import { Icon } from "../Icon";
import { memberAsks, roomAsks, RoomPolling, RoomRow } from "../multi-agent/Rooms";
import { roomsWork, team, useTeam } from "../multi-agent/state";
import { startDrag } from "./drag";
import { Entry } from "./Entry";
import { openAccountMenu, openBotMenu, openCreateMenu, openRoomMenu, openSectionMenu } from "./menus";

const BUSY: ReadonlySet<Mood> = new Set(["thinking", "working", "speaking"]);

function Row({ bot, selected }: { bot: Bot; selected: boolean }) {
  const mood = useMood(bot);
  const status = useStatus(bot.id);
  const asks = useAsks(bot.id);
  const draft = useView((v) => v.drafts[bot.id]?.trim() ?? "");
  return (
    <Entry
      kind="bot"
      id={bot.id}
      name={bot.name}
      detail={status?.label}
      selected={selected}
      face={<Avatar bot={bot} size="var(--row-avatar)" state={mood} />}
      badge={bot.shared && <Icon name="people" size={14} />}
      asleep={mood === "sleeping"}
      asks={asks}
      busy={BUSY.has(mood)}
      unread={bot.unread ?? false}
      draft={draft}
      onSelect={() => selectBot(bot.id)}
    />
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
      <button data-action="toggle-section" title={titleOf(name)} aria-expanded={open} onClick={() => toggleSection(name)}>
        <span>{titleOf(name)}</span>
        <Icon name="chevronRight" size={18} />
      </button>
    </h3>
  );
}

function Archived({ bots, selected }: { bots: readonly Bot[]; selected: string | undefined }) {
  const [open, setOpen] = useState(false);
  const label = `Archived (${bots.length})`;
  return (
    <details className="archived" id="archived" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary title={label}>
        <span>{label}</span>
        <Icon name="chevronRight" size={18} />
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
  const pinned = visible.filter(isPinned);
  const rooms = useTeam((value) => value.rooms);
  const openRoom = useTeam((value) => value.open);
  const selected = openRoom ? undefined : currentBot?.id;
  const layout = useView((v) => v.sidebar) ?? emptyLayout;
  const groups = groupsOf(bots, rooms.map(({ id }) => id), layout);
  const asking = new Set(useAskingBots().split("\n"));
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(keepSections, [bots]);
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const roomById = new Map(rooms.map((room) => [room.id, room]));
  const isOpen = (name: string) => groups.length === 1 || !layout.collapsed.includes(name);
  return (
    <>
      <div className="sidebar-scroll" ref={scroller} onContextMenu={openMenuAtPointer} onPointerDown={({ nativeEvent }) => startDrag(nativeEvent)}>
        {roomsWork() && <RoomPolling />}
        <div className="sidebar-list">
          <div className="pinned" id="pinned" role="group" aria-label="Pinned bots">
            {pinned.map((bot) => (
              <Row key={bot.id} bot={bot} selected={bot.id === selected} />
            ))}
          </div>
          <nav className="roster" id="roster" aria-label="All Bots">
            {groups.flatMap(({ name, entries }) => [
              groups.length > 1 && (
                <SectionHead key={`section-${name}`} name={name} open={isOpen(name)} />
              ),
              groups.length > 1 && entries.length === 0 && isOpen(name) && <p key={`empty-${name}`} className="roster-empty">Drag Bots or rooms here</p>,
              ...entries.map(({ kind, id }) => {
                const bot = kind === "bot" ? botById.get(id) : undefined;
                const room = kind === "room" ? roomById.get(id) : undefined;
                const current = id === (kind === "bot" ? selected : openRoom);
                // A folded section still shows who needs the user, and the chat that is open.
                if (!isOpen(name) && !current && !(room ? roomAsks(room) : asking.has(id))) return null;
                if (bot) return <Row key={id} bot={bot} selected={current} />;
                return room && <RoomRow key={`room-${id}`} room={room} selected={current} />;
              }),
            ])}
          </nav>
          {archived.length > 0 && <Archived bots={archived} selected={selected} />}
        </div>
      </div>
      <Away scroller={scroller} />
    </>
  );
}

interface OutOfSight {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly above: boolean;
}

/** Less of a row than this in view does not count as seen. */
const IN_VIEW = 48;
/** What the button covers of a collapsed list: `--away-above` and `--away-below` in the styles. */
const COVERED = 56;

/** Fades the ends of the list that hide more rows, and offers the way to a row that asks for the user out of sight. */
function Away({ scroller }: { scroller: RefObject<HTMLDivElement | null> }) {
  const { compact } = useLayout();
  const [away, setAway] = useState<OutOfSight | null>(null);
  const row = useRef<HTMLElement | null>(null);
  const room = useTeam((value) => value.rooms.find(({ id }) => id === away?.id));
  const face = room?.members.find(memberAsks)?.id ?? away?.id;
  const bot = useWorld((world) => world.bots.find(({ id }) => id === face));
  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const check = () => {
      list.toggleAttribute("data-above", list.scrollTop > 2);
      list.toggleAttribute("data-below", list.scrollTop + list.clientHeight < list.scrollHeight - 2);
      const { top, bottom } = list.getBoundingClientRect();
      const asking = [...list.querySelectorAll<HTMLElement>(".row[data-asks]")].map((el) => ({ el, box: el.getBoundingClientRect() }));
      const outside = (from: number, to: number) => asking.filter(({ box }) => box.top > to - IN_VIEW || box.bottom < from + IN_VIEW);
      let hidden = outside(top, bottom);
      if (compact && hidden[0]) hidden = hidden[0].box.top < top ? outside(top + COVERED, bottom) : outside(top, bottom - COVERED);
      const first = row.current = hidden[0]?.el ?? null;
      const next = first && { id: first.dataset.bot ?? first.dataset.room ?? "", name: first.querySelector(".row-name")?.textContent ?? "", count: hidden.length, above: first.getBoundingClientRect().top < top };
      setAway((last) => (last?.id === next?.id && last?.name === next?.name && last?.count === next?.count && last?.above === next?.above ? last : next));
    };
    check();
    const sizes = new ResizeObserver(check);
    sizes.observe(list);
    for (const child of list.children) sizes.observe(child);
    const marks = new MutationObserver(check);
    marks.observe(list, { subtree: true, childList: true, attributeFilter: ["data-asks"] });
    list.addEventListener("scroll", check, { passive: true });
    return () => {
      sizes.disconnect();
      marks.disconnect();
      list.removeEventListener("scroll", check);
    };
  }, [scroller, compact]);
  if (!away) return null;
  const label = away.count === 1 ? "1 needs you" : `${away.count} need you`;
  return (
    <button
      className="sidebar-away"
      data-above={away.above ? "" : undefined}
      aria-label={`${label}. Show ${away.name}`}
      title={`${label}. Show ${away.name}`}
      onClick={() => {
        row.current?.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" });
        row.current?.focus({ preventScroll: true });
      }}
    >
      <span className="sidebar-away-label">{label}</span>
      {bot && <Avatar bot={bot} size="24px" still />}
      <b className="sidebar-away-jump" aria-hidden="true">
        <Icon name={away.above ? "chevronUp" : "chevronDown"} size={16} />
        {away.count > 1 ? away.count : ""}?
      </b>
    </button>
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

function AccountButton() {
  const name = useAccountName();
  const update = useUpdateAvailable();
  const label = `Account menu, ${name}${update ? ", update ready" : ""}`;
  return (
    <button
      className="account"
      data-action="account-menu"
      aria-label={label}
      aria-haspopup="menu"
      title={update ? `${name}\nUpdate ready` : name}
      onClick={(event) => openAccountMenu(event.currentTarget, update)}
    >
      <span className="skydocked-mark" aria-hidden="true" />
      {update && <span className="account-update" aria-hidden="true"><Icon name="chevronDown" size={12} /></span>}
      <span className="sidebar-account-name">{name}</span>
    </button>
  );
}

export const Sidebar = () => (
  <>
    <div className="sidebar-top">
      <Toggle />
      <button className="round" data-action="open-palette" aria-label="Search" title="Search  Ctrl K" onClick={openPalette}>
        <Icon name="search" size={18} />
      </button>
    </div>
    <Bots />
    <div className="sidebar-foot">
      <AccountButton />
      <button
        className="round"
        data-action="create-menu"
        aria-label="Create new"
        aria-haspopup="menu"
        title="Create new"
        onClick={(event) => openCreateMenu(event.currentTarget)}
      >
        <Icon name="plus" size={18} />
      </button>
    </div>
  </>
);

import { useEffect } from "react";
import type { Bot, LibraryItem } from "../../core/types";
import { useStore } from "../../lib/store";
import { isNative } from "../../native/bridge";
import { useDesktopStatus } from "../../native/desktop";
import { library } from "../../ui/library";
import { onTurnEnded, useLayout, useView, useWorld, view } from "../../ui/session";
import { openFile } from "../dialogs/file";
import { openWorkspaceFile } from "../dialogs/workspace-file";
import { Icon } from "../Icon";
import { FileThumb } from "../Picture";
import { FILTERS } from "./filters";
import { groupsOf, idOf, type Row } from "./groups";
import { Empty, LibraryNotice } from "./LibraryNotice";
import { openLibraryItemMenu, openSortMenu, openWorkspaceItemMenu } from "./menus";
import { Section } from "./Section";

const GROUP_SIZE = 6;
const NO_ITEMS: readonly LibraryItem[] = [];

interface Actions<T> {
  open: (item: T) => void;
  openMenu: (anchor: HTMLElement, item: T) => void;
}

function FileRow<T extends Row>({ item, open, openMenu }: Actions<T> & { item: T }) {
  const id = idOf(item);
  const folder = item.path?.slice(0, -item.name.length - 1);
  return (
    <div className="library-row">
      <button className="library-open" data-action="open-library-item" data-name={id} onClick={() => open(item)}>
        <FileThumb {...item} />
        <span>
          <b>{item.name}</b>
          <small>{[item.type, item.size, folder].filter(Boolean).join(" · ")}</small>
        </span>
      </button>
      <button
        className="library-more"
        data-action="library-item-menu"
        data-name={id}
        aria-label={`More for ${id}`}
        aria-haspopup="menu"
        onClick={(event) => openMenu(event.currentTarget, item)}
      >
        <Icon name="more" size={16} />
      </button>
    </div>
  );
}

function Group<T extends Row>({ name, items, ...actions }: Actions<T> & { name: string; items: readonly T[] }) {
  const expanded = useView((v) => v.expandedGroups[name] === true);
  const shown = expanded ? items : items.slice(0, GROUP_SIZE);
  const showAll = () => view.set({ expandedGroups: { ...view.get().expandedGroups, [name]: true } });
  return (
    <Section id={`library-${name}`} title={name || "Everything"}>
      <div className="panel-card library-card">
        {shown.map((item) => (
          <FileRow key={idOf(item)} item={item} {...actions} />
        ))}
        {items.length > shown.length && (
          <button className="show-more" data-action="library-more" data-group={name} onClick={showAll}>
            Show more
          </button>
        )}
      </div>
    </Section>
  );
}

function Results<T extends Row>({ items, ...actions }: Actions<T> & { items: readonly T[] }) {
  const query = useView((v) => v.query);
  const filter = useView((v) => v.filter);
  const sort = useView((v) => v.sort);
  const groups = groupsOf(items, { query, filter, sort });
  if (!groups.size) return <p className="library-none">{query ? "No matching results" : "Nothing of this type yet"}</p>;
  return [...groups].map(([name, group]) => <Group key={name} name={name} items={group} {...actions} />);
}

function SampleFiles({ bot }: { bot: Bot }) {
  const items = useWorld((world) => world.library[bot.id] ?? NO_ITEMS);
  if (!items.length) {
    return (
      <Empty title="Nothing here yet">
        <p>{`Pages, images and files ${bot.name} makes will show up here.`}</p>
      </Empty>
    );
  }
  return <Results items={items} open={openFile} openMenu={(anchor, item) => openLibraryItemMenu(anchor, bot.id, item)} />;
}

const refresh = () => void library.refresh();

function WorkspaceFiles() {
  const state = useStore(library, (value) => value);
  const { detailsOpen } = useLayout();
  const runs = useWorld((world) => world.runs);
  const agentd = useDesktopStatus()?.agentd.state;
  /* Skydocked follows only the runs that it sees start, so a short one shows up in the list of runs alone. */
  useEffect(() => {
    if (!detailsOpen) return;
    refresh();
    return onTurnEnded(refresh);
  }, [detailsOpen, runs, agentd]);
  return (
    <LibraryNotice {...state} onRetry={refresh}>
      {(items) => <Results items={items} open={openWorkspaceFile} openMenu={openWorkspaceItemMenu} />}
    </LibraryNotice>
  );
}

export function Library({ bot }: { bot: Bot }) {
  const query = useView((v) => v.query);
  const filter = useView((v) => v.filter);
  return (
    <div className="library">
      <label className="library-search">
        <Icon name="search" size={16} />
        <input
          id="library-search"
          data-input="library"
          placeholder="Search"
          aria-label="Search the Library"
          value={query}
          onChange={(event) => view.set({ query: event.target.value })}
        />
        <button data-action="library-clear" aria-label="Clear search" hidden={!query} onClick={() => view.set({ query: "", filter: "all" })}>
          <Icon name="close" size={16} />
        </button>
      </label>
      <div className="filters" role="group" aria-label="Type">
        {FILTERS.map(({ id, label }) => (
          <button
            key={id}
            className="filter"
            data-action="set-filter"
            data-filter={id}
            aria-pressed={id === filter}
            onClick={() => view.set({ filter: id })}
          >
            {label}
          </button>
        ))}
        {isNative && (
          <button className="filter-sort" data-action="library-refresh" aria-label="Refresh the Library" onClick={refresh}>
            <Icon name="refresh" size={16} />
          </button>
        )}
        <button
          className="filter-sort"
          data-action="sort-menu"
          aria-label="Sort and filter"
          aria-haspopup="menu"
          onClick={(event) => openSortMenu(event.currentTarget)}
        >
          <Icon name="filter" size={16} />
        </button>
      </div>
      <div id="library-list">
        {isNative ? <WorkspaceFiles /> : <SampleFiles bot={bot} />}
      </div>
    </div>
  );
}

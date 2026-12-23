import type { Bot, LibraryItem } from "../../core/types";
import { useView, useWorld, view } from "../../ui/session";
import type { Filter, Sort } from "../../ui/state";
import { openFile } from "../dialogs/file";
import { Icon } from "../Icon";
import { FileThumb } from "../Picture";
import { FILTERS } from "./filters";
import { openLibraryItemMenu, openSortMenu } from "./menus";
import { Section } from "./Section";

const GROUP_SIZE = 6;
const NO_ITEMS: readonly LibraryItem[] = [];

interface Choice {
  query: string;
  filter: Filter;
  sort: Sort;
}

function choose(items: readonly LibraryItem[], { query, filter, sort }: Choice) {
  const needle = query.trim().toLowerCase();
  const found = items.filter((item) => (filter === "all" || item.filter === filter) && item.name.toLowerCase().includes(needle));
  if (sort.by === "Name") found.sort((a, b) => a.name.localeCompare(b.name));
  if (sort.order === "Ascending") found.reverse();
  return found;
}

function groupKey(item: LibraryItem, group: Sort["group"]) {
  switch (group) {
    case "Time":
      return item.group;
    case "Type":
      return item.type;
    case "None":
      return "";
    default:
      return group satisfies never;
  }
}

const Row = ({ bot, item }: { bot: Bot; item: LibraryItem }) => (
  <div className="library-row">
    <button className="library-open" data-action="open-library-item" data-name={item.name} onClick={() => openFile(item)}>
      <FileThumb {...item} />
      <span>
        <b>{item.name}</b>
        <small>{item.size ? `${item.type} · ${item.size}` : item.type}</small>
      </span>
    </button>
    <button
      className="library-more"
      data-action="library-item-menu"
      data-name={item.name}
      aria-label={`More for ${item.name}`}
      aria-haspopup="menu"
      onClick={(event) => openLibraryItemMenu(event.currentTarget, bot.id, item)}
    >
      <Icon name="more" size={16} />
    </button>
  </div>
);

function Group({ bot, name, items }: { bot: Bot; name: string; items: readonly LibraryItem[] }) {
  const expanded = useView((v) => v.expandedGroups[name] === true);
  const shown = expanded ? items : items.slice(0, GROUP_SIZE);
  const showAll = () => view.set({ expandedGroups: { ...view.get().expandedGroups, [name]: true } });
  return (
    <Section id={`library-${name}`} title={name || "Everything"}>
      <div className="panel-card library-card">
        {shown.map((item) => (
          <Row key={item.name} bot={bot} item={item} />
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

function Results({ bot, query, filter }: { bot: Bot; query: string; filter: Filter }) {
  const items = useWorld((world) => world.library[bot.id] ?? NO_ITEMS);
  const sort = useView((v) => v.sort);
  if (!items.length) {
    return (
      <div className="empty">
        <Icon name="page" size={26} />
        <b>Nothing here yet</b>
        <p>{`Pages, images and files ${bot.name} makes will show up here.`}</p>
      </div>
    );
  }
  const found = choose(items, { query, filter, sort });
  if (!found.length) return <p className="library-none">{query ? "No matching results" : "Nothing of this type yet"}</p>;
  return [...Map.groupBy(found, (item) => groupKey(item, sort.group))].map(([name, group]) => (
    <Group key={name} bot={bot} name={name} items={group} />
  ));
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
        <Results bot={bot} query={query} filter={filter} />
      </div>
    </div>
  );
}

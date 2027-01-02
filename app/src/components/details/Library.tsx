import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactElement } from "react";
import { flushSync } from "react-dom";
import type { Bot, LibraryItem } from "../../core/types";
import { paths } from "../../lib/icon-paths";
import { useStore } from "../../lib/store";
import { isNative } from "../../native/bridge";
import { useDesktopStatus } from "../../native/desktop";
import { library } from "../../ui/library";
import { onTurnEnded, useLayout, useView, useWorld, view } from "../../ui/session";
import { openFile } from "../dialogs/file";
import { openWorkspaceFile } from "../dialogs/workspace-file";
import { cssVars } from "../Avatar";
import { Icon } from "../Icon";
import { focusLibraryRow, GROUP_SIZE, LibraryRows } from "./LibraryRows";
import { LibraryThumb, useThumbnail } from "./LibraryThumb";
import { FILTERS } from "./filters";
import { folderLabels, groupsOf, idOf, type Row } from "./groups";
import { Empty, LibraryNotice } from "./LibraryNotice";
import { openLibraryItemMenu, openSortMenu, openWorkspaceItemMenu } from "./menus";
import { Section } from "./Section";

/* Row icons are CSS masks: WebKit lays out every inline SVG on its own, and each row had three. */
const mask = (viewBox: string, attributes: string, body: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="none" stroke="#000" ${attributes}>${body}</svg>`)}")`;
const ROW_ICONS = cssVars({
  "--library-folder": mask("0 0 16 16", 'stroke-width="1.4"', '<path d="M1.5 4Q1.5 3 2.5 3H6L8 5H13.5Q14.5 5 14.5 6V12Q14.5 13 13.5 13H2.5Q1.5 13 1.5 12Z"/>'),
  "--library-doc": mask("0 0 28 33", 'stroke-opacity=".7"', '<path d="M5 1H17L26 10V28Q26 32 22 32H5Q2 32 2 29V4Q2 1 5 1Z" fill="#000" fill-opacity=".12"/><path d="M17 1V8Q17 10 19 10H26"/>'),
  "--library-more": mask("0 0 24 24", 'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"', paths.more),
});
const NO_ITEMS: readonly LibraryItem[] = [];

interface Actions<T> {
  open: (item: T) => void;
  openMenu: (anchor: HTMLElement, item: T) => void;
}

const FileRow = memo(function FileRow<T extends Row>({ item, folder, hidden, open, openMenu }: Actions<T> & { item: T; folder: string; hidden: boolean }) {
  const id = idOf(item);
  const { ref, preview } = useThumbnail(item);
  const fullFolder = item.path?.slice(0, -item.name.length - 1);
  return (
    <div className="library-row">
      <button
        ref={ref}
        className="library-open"
        tabIndex={hidden ? -1 : undefined}
        data-action="open-library-item"
        data-name={id}
        title={id}
        aria-label={[id, item.type, item.size, preview?.duration].filter(Boolean).join(", ")}
        onClick={() => open(item)}
      >
        <LibraryThumb item={item} src={preview?.src} />
        <span className="library-label">
          <b>{item.name}</b>
          {item.size && <small className="library-size">{item.size}</small>}
          {folder ? (
            <small className="library-folder">
              <span><bdi>{folder}</bdi></span>
              {folder !== fullFolder && <bdi className="library-full-path">{fullFolder}</bdi>}
            </small>
          ) : (
            <small className="library-kind">{item.type}</small>
          )}
          {preview?.duration && <small className="library-duration">{preview.duration}</small>}
        </span>
      </button>
      <button
        className="library-more"
        tabIndex={hidden ? -1 : undefined}
        data-action="library-item-menu"
        data-name={id}
        aria-label={`More for ${id}`}
        aria-haspopup="menu"
        onClick={(event) => openMenu(event.currentTarget, item)}
      />
    </div>
  );
}) as <T extends Row>(props: Actions<T> & { item: T; folder: string; hidden: boolean }) => ReactElement;

interface GroupProps<T extends Row> extends Actions<T> {
  name: string;
  items: readonly T[];
  folderOf: (item: T) => string;
}

function Group<T extends Row>({ name, items, folderOf, open, openMenu }: GroupProps<T>) {
  const expanded = useView((v) => v.expandedGroups[name] === true);
  const limit = expanded ? items.length : Math.min(items.length, GROUP_SIZE);
  const showAll = ({ currentTarget, detail }: MouseEvent<HTMLButtonElement>) => {
    const card = currentTarget.parentElement!;
    const fromKeyboard = detail === 0 && currentTarget.matches(":focus");
    flushSync(() => view.set({ expandedGroups: { ...view.get().expandedGroups, [name]: true } }));
    if (fromKeyboard) focusLibraryRow(card, GROUP_SIZE);
  };
  const renderRow = useCallback((item: T, _: number, hidden: boolean) => <FileRow item={item} folder={folderOf(item)} hidden={hidden} open={open} openMenu={openMenu} />, [folderOf, open, openMenu]);
  const count = limit < items.length ? `${limit} of ${items.length}` : items.length;
  return (
    <Section id={`library-${name}`} title={name || "Everything"} aside={<span className="library-count">{count}</span>}>
      <div className="panel-card library-card">
        <LibraryRows items={items} limit={limit} renderRow={renderRow} />
        {limit < items.length && (
          <button className="show-more" data-action="library-more" data-group={name} onClick={showAll}>
            Show all {items.length} files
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
  const folderOf = useMemo(() => folderLabels(items), [items]);
  const groups = useMemo(() => groupsOf(items, { query, filter, sort }), [items, query, filter, sort]);
  if (!groups.size) return <p className="library-none">{query ? "No matching results" : "Nothing of this type yet"}</p>;
  return [...groups].map(([name, group]) => <Group key={name} name={name} items={group} folderOf={folderOf} {...actions} />);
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

/** Every Bot works in one workspace, so each of them shows the same files. */
export function useWorkspaceFiles() {
  const state = useStore(library, (value) => value);
  const { detailsOpen } = useLayout();
  const runs = useWorld((world) => world.runs);
  const agentd = useDesktopStatus()?.agentd.state;
  /* Skydocked follows only the runs that it sees start, so a short one shows up in the list of runs alone. */
  useEffect(() => {
    if (!isNative || !detailsOpen) return;
    library.requestRefresh();
    return onTurnEnded(library.requestRefresh);
  }, [detailsOpen, runs, agentd]);
  return state;
}

function WorkspaceFiles() {
  const state = useWorkspaceFiles();
  return (
    <LibraryNotice {...state} onRetry={refresh}>
      {(items) => <Results items={items} open={openWorkspaceFile} openMenu={openWorkspaceItemMenu} />}
    </LibraryNotice>
  );
}

export function Library({ bot }: { bot: Bot }) {
  const query = useView((v) => v.query);
  const filter = useView((v) => v.filter);
  const sort = useView((v) => v.sort);
  const search = useRef<HTMLInputElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = tools.current!;
    const files = list.current!;
    const observer = new ResizeObserver(() => files.style.setProperty("--library-tools-height", `${bar.offsetHeight}px`));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const bar = tools.current!;
    const pane = document.getElementById("details-scroll")!;
    const top = bar.parentElement!.offsetTop - parseFloat(getComputedStyle(bar).top);
    if (pane.scrollTop > top) pane.scrollTop = Math.max(0, top);
  }, [filter, query, sort]);
  return (
    <div className="library" style={ROW_ICONS}>
      <div className="library-tools" ref={tools}>
        <label className="library-search">
          <Icon name="search" size={16} />
          <input
            ref={search}
            id="library-search"
            data-input="library"
            placeholder="Search files"
            aria-label="Search the Library"
            value={query}
            onChange={(event) => view.set({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                focusLibraryRow(list.current!, 0);
              }
            }}
          />
          <button data-action="library-clear" aria-label="Clear search" hidden={!query} onClick={() => { view.set({ query: "" }); search.current?.focus(); }}>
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
      </div>
      <div id="library-list" ref={list}>
        {isNative ? <WorkspaceFiles /> : <SampleFiles bot={bot} />}
      </div>
    </div>
  );
}

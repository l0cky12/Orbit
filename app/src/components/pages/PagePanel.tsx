import { useEffect, useLayoutEffect, useRef } from "react";
import type { PageFormat, PageView } from "../../core/pages";
import { shell, troubleOf } from "../../native/bridge";
import { copyLater, saveFile } from "../../ui/actions";
import { openMenu, toast, type MenuEntry } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { Loading } from "../Loading";
import "./pages.css";
import { PageFrame } from "./PageFrame";
import { openPageShare } from "./PageShare";
import { closePage, reloadPage, showVersion, usePage, useViewer } from "./state";

const NOT_EXPORTED = "The Page could not be exported";

const dateOf = (at: string) => new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const versionsOf = ({ version, latest, revisions }: PageView): MenuEntry[] =>
  revisions.map((revision) => ({
    label: `Version ${revision.version}`,
    value: dateOf(revision.updatedAt),
    checked: revision.version === version,
    run: () => showVersion(revision.version === latest ? null : revision.version),
  }));

export function exportsOf({ id, version }: PageView): MenuEntry[] {
  const fileAs = (format: PageFormat) => shell.exportPage(id, version, format);
  const copy = (format: PageFormat, said: string) => () => void copyLater(fileAs(format).then(({ text }) => text), said, NOT_EXPORTED);
  const download = (format: PageFormat) => () =>
    void fileAs(format).then(saveFile, (error: unknown) => toast(`${NOT_EXPORTED}: ${troubleOf(error)}`));
  return [
    { label: "Copy as Markdown", icon: "copy", run: copy("markdown", "Copied the Page as Markdown") },
    { label: "Copy as HTML", icon: "copy", run: copy("html", "Copied the Page as HTML") },
    "-",
    { label: "Download Markdown", icon: "download", run: download("markdown") },
    { label: "Download HTML", icon: "download", run: download("html") },
  ];
}

function Panel({ botId, id }: { botId: string; id: string }) {
  const viewer = useViewer();
  const { page, trouble } = usePage(botId, id, viewer);
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    close.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
    };
  }, []);
  return (
    <aside className="page-panel" id="page-panel" aria-label="Page">
      <header className="page-head">
        {page && (
          <>
            <button className="pill page-versions" data-action="page-versions" aria-haspopup="menu" onClick={({ currentTarget }) => openMenu(currentTarget, versionsOf(page), { width: 240 })}>
              Version {page.version} <Icon name="chevronDown" size={13} />
            </button>
            <button className="pill" data-action="share-page" onClick={() => openPageShare(page, reloadPage)}>{page.share ? "Shared" : "Share"}</button>
            <button className="round" data-action="export-page" aria-label="Copy or download" aria-haspopup="menu" onClick={({ currentTarget }) => openMenu(currentTarget, exportsOf(page), { alignEnd: true })}>
              <Icon name="download" size={16} />
            </button>
          </>
        )}
        <button ref={close} className="round" data-action="close-page" aria-label="Close Page" onClick={closePage}>
          <Icon name="close" size={16} />
        </button>
      </header>
      {page && page.version < page.latest && (
        <p className="page-old" role="status">
          This is version {page.version} of {page.latest}.
          <button className="link-button" data-action="latest-page" onClick={() => showVersion(null)}>Show the latest</button>
        </p>
      )}
      {page ? <PageFrame page={page} /> : trouble === null ? <Loading label="Opening the Page" /> : (
        <div className="page-trouble" role="alert">
          <p>{`The Page could not be opened: ${trouble}`}</p>
          <button className="pill" onClick={reloadPage}>Try again</button>
        </div>
      )}
    </aside>
  );
}

export function PagePanel({ botId }: { botId: string }) {
  const { id } = useViewer();
  useEffect(() => closePage, [botId]);
  return id === null ? null : <Panel botId={botId} id={id} key={id} />;
}

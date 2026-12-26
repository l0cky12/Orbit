import type { PageCall, PageRef } from "../../core/pages";
import { shell } from "../../native/bridge";
import { params } from "../../ui/params";
import { Icon } from "../Icon";
import "./pages.css";
import { openPage, useViewer } from "./state";

/** Quick Chat has no room for a Page, so it opens the main window. */
const open = (id: string, botId: string) => (params.quick === null ? openPage(id) : void shell.openMain(botId));

export function PageCard({ call, page: { id, title, version }, botId }: { call: PageCall; page: PageRef; botId: string }) {
  const isOpen = useViewer().id === id;
  return (
    <button className="card page-card" data-action="open-page" aria-pressed={isOpen} onClick={() => open(id, botId)}>
      <span className="page-card-icon"><Icon name="page" size={20} /></span>
      <span className="page-card-text">
        <b>{title}</b>
        <small>{`${call.change === "created" ? "Page created" : "Page updated"} · Version ${version}`}</small>
      </span>
      <span className="pill is-quiet">{isOpen ? "Viewing" : "Open"}</span>
    </button>
  );
}

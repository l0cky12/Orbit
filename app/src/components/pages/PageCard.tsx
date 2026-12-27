import { useEffect, useRef, useState } from "react";
import type { PageCall, PageRef } from "../../core/pages";
import { shell } from "../../native/bridge";
import { openMenu } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { Icon } from "../Icon";
import { PageFrame } from "./PageFrame";
import { exportsOf } from "./PagePanel";
import { openPage, usePage } from "./state";
import "./pages.css";

type Props = { call: PageCall; page: PageRef; botId: string };

function Preview({ botId, id }: { botId: string; id: string }) {
  const { page, trouble } = usePage(botId, id, { version: null, changes: 0 });
  if (!page) return trouble ? <div className="page-crop">Preview unavailable</div> : null;
  return (
    <>
      <div className="page-crop" inert><PageFrame page={page} preview /></div>
      <button className="round page-more" aria-label="Page options" aria-haspopup="menu"
        onClick={({ currentTarget }) => openMenu(currentTarget, exportsOf(page), { alignEnd: true })}>
        <Icon name="more" size={18} />
      </button>
    </>
  );
}

export function PageCard({ call, page: { id, title, version }, botId }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false), { rootMargin: "400px" });
    if (card.current) observer.observe(card.current);
    return () => observer.disconnect();
  }, []);
  const open = () => params.quick === null ? openPage(id) : void shell.openMain(botId);
  return (
    <div className="page-card" ref={card}>
      {visible && <Preview botId={botId} id={id} />}
      <button className="page-open" data-action="open-page" onClick={open}>
        <span className="page-card-icon" aria-hidden="true"><i /><i /><i /><i /></span>
        <span className="page-card-text">
          <b>{title}</b>
          <small title={`Page ${call.change} · Version ${version}`}>Page</small>
        </span>
      </button>
    </div>
  );
}

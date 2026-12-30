import { useLayoutEffect, useRef, type ComponentType, type KeyboardEvent } from "react";
import type { Bot } from "../../core/types";
import { toggleDetails } from "../../ui/actions";
import { useView, view } from "../../ui/session";
import { TABS, type Tab } from "../../ui/state";
import { useManage } from "../dialogs/bot-dialogs";
import { Icon } from "../Icon";
import { Activity } from "./Activity";
import { Browser } from "./Browser";
import { Hero } from "./Hero";
import { Library } from "./Library";

const PANELS = { activity: Activity, library: Library, browser: Browser } satisfies Record<Tab, ComponentType<{ bot: Bot }>>;
const TAB_LABELS = { activity: "Activity", library: "Library", browser: "Browser" } satisfies Record<Tab, string>;

export function Details({ bot }: { bot: Bot }) {
  const tab = useView((v) => v.tab);
  const manage = useManage(bot);
  const Panel = PANELS[tab];
  const scroll = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const element = scroll.current!;
    const key = JSON.stringify([bot.id, tab]);
    element.scrollTop = positions.current.get(key) ?? 0;
    const remember = () => positions.current.set(key, element.scrollTop);
    element.addEventListener("scroll", remember);
    return () => element.removeEventListener("scroll", remember);
  }, [bot.id, tab]);

  const navigate = (event: KeyboardEvent, index: number) => {
    const count = TABS.length;
    const next = { ArrowRight: (index + 1) % count, ArrowLeft: (index + count - 1) % count, Home: 0, End: count - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = TABS[next]!;
    view.set({ tab: target });
    document.getElementById(`tab-${target}`)?.focus({ preventScroll: true });
  };

  return (
    <div className="details-inner">
      <header className="details-head">
        <div className="hero" id="hero">
          <Hero key={bot.id} bot={bot} />
        </div>
        <button className="round" data-action="manage" aria-label="Manage Bot" title="Manage Bot" onClick={manage}>
          <Icon name="gear" size={17} />
        </button>
        <button className="round" data-action="toggle-details" aria-label="Close details" title="Close details" onClick={toggleDetails}>
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="details-scroll scrolls" id="details-scroll" ref={scroll}>
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} data-tab={tab}>
          <Panel bot={bot} />
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Details">
        {TABS.map((id, index) => (
          <button
            key={id}
            role="tab"
            className="tab"
            id={`tab-${id}`}
            data-action="set-tab"
            data-tab={id}
            aria-controls="tab-panel"
            aria-selected={id === tab}
            tabIndex={id === tab ? 0 : -1}
            onKeyDown={(event) => navigate(event, index)}
            onClick={() => view.set({ tab: id })}
          >
            <Icon name={id === "activity" ? "clock" : id === "library" ? "page" : "globe"} size={16} />
            {TAB_LABELS[id]}
          </button>
        ))}
      </div>
    </div>
  );
}

import type { ComponentType } from "react";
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
  return (
    <div className="details-inner">
      <header className="details-head">
        <button className="round" data-action="manage" aria-label="Manage Bot" data-tip="Manage" onClick={manage}>
          <Icon name="gear" size={18} />
        </button>
        <button className="round" data-action="toggle-details" aria-label="Close details" onClick={toggleDetails}>
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="details-scroll scrolls" id="details-scroll">
        <div className="hero" id="hero">
          <Hero key={bot.id} bot={bot} />
        </div>
        <div className="tabs" role="tablist" aria-label="Details">
          {TABS.map((id) => (
            <button
              key={id}
              role="tab"
              className="tab"
              id={`tab-${id}`}
              data-action="set-tab"
              data-tab={id}
              aria-controls="tab-panel"
              aria-selected={id === tab}
              onClick={() => view.set({ tab: id })}
            >
              {TAB_LABELS[id]}
            </button>
          ))}
        </div>
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} data-tab={tab}>
          <Panel bot={bot} />
        </div>
      </div>
    </div>
  );
}

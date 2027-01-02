import { useLayoutEffect, useRef, type ComponentType } from "react";
import type { Bot } from "../../core/types";
import { toggleDetails, toggleNotifications } from "../../ui/actions";
import { useView } from "../../ui/session";
import type { Tab } from "../../ui/state";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { Browser } from "./Browser";
import { Library } from "./Library";
import { openPage } from "./navigate";
import { Overview } from "./Overview";
import { RoutinesPage } from "./RoutinesPage";
import { SkillsPage } from "./SkillsPage";

const PAGES = {
  activity: { title: "Bot details", Page: Overview },
  library: { title: "Library", Page: Library },
  browser: { title: "Browser", Page: Browser },
  routines: { title: "Routines", Page: RoutinesPage },
  skills: { title: "Skills", Page: SkillsPage },
} satisfies Record<Tab, { title: string; Page: ComponentType<{ bot: Bot }> }>;

function Notifications({ bot }: { bot: Bot }) {
  const allowed = useView((v) => v.prefs.notify);
  const muted = useView((v) => v.mutedBots?.includes(bot.id) ?? false);
  return (
    <footer className="details-foot">
      <Icon name="bell" size={18} />
      <span>
        <b>Notifications</b>
        <small>{!allowed ? "Off for every Bot in Settings" : muted ? "Off. New replies still show a dot" : "Replies, questions and routines"}</small>
      </span>
      <Switch
        on={allowed && !muted} disabled={!allowed} label={`Notifications from ${bot.name}`}
        onToggle={() => toggleNotifications(bot.id)} data={{ "data-action": "toggle-notifications" }}
      />
    </footer>
  );
}

export function Details({ bot }: { bot: Bot }) {
  const tab = useView((v) => v.tab);
  const { title, Page } = PAGES[tab];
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

  return (
    <div className="details-inner">
      <header className="details-head">
        {tab !== "activity" && (
          <button className="round" id="details-back" data-action="set-tab" data-tab="activity" aria-label="Back to Bot details" title="Back" onClick={() => openPage("activity")}>
            <Icon name="chevronRight" size={17} />
          </button>
        )}
        <h2 id="details-title">{title}</h2>
        <button className="round" id="details-close" data-action="toggle-details" aria-label="Close details" title="Close details" onClick={toggleDetails}>
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="details-scroll scrolls" id="details-scroll" ref={scroll}>
        <div id="tab-panel" role="region" aria-labelledby="details-title" data-tab={tab}>
          <Page bot={bot} />
        </div>
      </div>
      {tab === "activity" && <Notifications bot={bot} />}
    </div>
  );
}

import { useEffect, useLayoutEffect, useState, type ComponentType } from "react";
import { AvatarSheen } from "./components/Avatar";
import { Chat } from "./components/chat/Chat";
import { Details } from "./components/details/Details";
import { Loading } from "./components/Loading";
import { Onboarding } from "./components/onboarding/Onboarding";
import { Overlays } from "./components/overlays/Overlays";
import { Sidebar } from "./components/sidebar/Sidebar";
import type { Bot } from "./core/types";
import { cx } from "./lib/cx";
import { closePanes } from "./ui/actions";
import { useCurrentBot, useLayout, useTheme, useWorld } from "./ui/session";

export function App({ Content = Panes }: { Content?: ComponentType<{ bot: Bot }> }) {
  const theme = useTheme();
  const phase = useWorld((world) => world.phase);
  const bot = useCurrentBot();
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <>
      <AvatarSheen />
      {phase === "ready" && bot ? <Content bot={bot} /> : <div className="app" id="app"><Loading label="Opening Orbit" /></div>}
      <Overlays />
    </>
  );
}

function Panes({ bot }: { bot: Bot }) {
  const { narrow, rail, single, compact, detailsOpen, sidebarOpen } = useLayout();
  const [starting, setStarting] = useState(true);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setStarting(false));
    return () => cancelAnimationFrame(frame);
  }, []);
  const frame = cx(
    "app",
    starting && "is-starting",
    single && "is-single",
    rail && "is-rail",
    narrow && "is-narrow",
    compact && "is-compact",
    detailsOpen && "has-details",
    sidebarOpen && "has-drawer",
    ((narrow && detailsOpen) || sidebarOpen) && "has-scrim",
  );
  return (
    <div className={frame} id="app">
      <Onboarding />
      <aside className="sidebar" id="sidebar" aria-label="Bots" inert={single && !sidebarOpen}>
        <Sidebar />
      </aside>
      <Chat bot={bot} />
      <aside className="details" id="details" aria-label="Bot details" inert={!detailsOpen}>
        <Details bot={bot} />
      </aside>
      <button className="scrim" data-action="close-panes" aria-label="Close panel" tabIndex={-1} onClick={closePanes} />
    </div>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { ArtifactPanel } from "./components/chat/ArtifactPanel";
import { AvatarSheen } from "./components/Avatar";
import { Chat } from "./components/chat/Chat";
import { Details } from "./components/details/Details";
import { openCreateBot } from "./components/dialogs/bot-dialogs";
import { HomeNotice } from "./components/dialogs/home-settings";
import { HOME, openSettings } from "./components/dialogs/settings";
import { Loading } from "./components/Loading";
import { MeetingProvider } from "./components/meetings/Meetings";
import { Onboarding } from "./components/onboarding/Onboarding";
import { Overlays } from "./components/overlays/Overlays";
import { PaneEdge, paneStyle, usePaneWidths } from "./components/PaneEdge";
import { PagePanel } from "./components/pages/PagePanel";
import { Sidebar } from "./components/sidebar/Sidebar";
import type { Bot } from "./core/types";
import { useStore } from "./lib/store";
import { cx } from "./lib/cx";
import { closePanes } from "./ui/actions";
import { openSky } from "./ui/splash";
import { home, mode, useCurrentBot, useLayout, useTheme, useView, useWorld } from "./ui/session";

export function App({ Content = Panes }: { Content?: ComponentType<{ bot: Bot }> }) {
  const theme = useTheme();
  const density = useView((v) => v.prefs.density);
  const phase = useWorld((world) => world.phase);
  const bot = useCurrentBot();
  useLayoutEffect(() => {
    Object.assign(document.documentElement.dataset, { theme, density });
  }, [theme, density]);

  const panes = phase === "ready" && bot ? <><Content bot={bot} /><Opened /></> : <Empty />;
  return (
    <>
      <AvatarSheen />
      {home ? (
        <div className="home-window">
          <HomeNotice sync={home} open={() => openSettings("account", HOME)} />
          {panes}
        </div>
      ) : panes}
      <Overlays />
    </>
  );
}

/** Goes with everything that the window can show first, apart from a loading state. */
function Opened() {
  useLayoutEffect(openSky, []);
  return null;
}

function Empty() {
  if (mode.kind === "error") return (
    <div className="loading home-empty" role="alert">
      <span className="skydocked-mark" aria-hidden="true" />
      <p>Skydocked could not check your account. {mode.message}</p>
      <button className="pill" onClick={() => location.reload()}>Try again</button>
      <Opened />
    </div>
  );
  if (home) return <EmptyHome sync={home} />;
  return <div className="app" id="app"><Loading label="Opening Skydocked" /></div>;
}

function EmptyHome({ sync }: { sync: NonNullable<typeof home> }) {
  const { state, unsaved } = useStore(sync.status, (s) => s);
  const writing = useView((v) => Object.values(v.drafts).some((text) => text.trim() !== ""));
  return (
    <div className="loading home-empty">
      {state === "loading" ? <Loading label="Opening Skydocked Home" /> : (
        <>
          <span className="skydocked-mark" aria-hidden="true" />
          <p>{sync.loaded() ? "No bots in this home" : "Skydocked could not load your bots."}</p>
          {sync.empty() && (
            <p>To bring existing work here, leave this Home empty. On the original computer, sign in and choose “Move this installation”.</p>
          )}
          {!sync.loaded() && (unsaved || writing) && (
            <p role="status">
              {unsaved && "Bot changes from your last session are kept on this device and will show when Skydocked Home opens. "}
              {writing && "Message drafts are kept on this device too."}
            </p>
          )}
          {state === "saved" && <button className="pill is-solid" onClick={() => openCreateBot()}>Create a bot</button>}
          {state === "offline" && <button className="pill is-solid" onClick={() => void sync.retry()}>Try again</button>}
          <button className="pill" onClick={() => openSettings("account", HOME)}>Skydocked Home settings</button>
          <Opened />
        </>
      )}
    </div>
  );
}

function useSidebarFocus({ single, compact, sidebarOpen }: ReturnType<typeof useLayout>) {
  useLayoutEffect(() => {
    const collapsed = `#menu-button, .sidebar ${compact ? ".only-full" : ".only-compact"}`;
    const drawer = sidebarOpen ? "#chat" : "#sidebar";
    if (!document.activeElement?.closest(single ? drawer : collapsed)) return;
    document.getElementById(single && !sidebarOpen ? "menu-button" : "sidebar-toggle")?.focus();
  }, [single, compact, sidebarOpen]);
}

/** Closing the details pane around the focus gives it back to the control that had it before the pane opened. */
function useDetailsFocus(open: boolean, narrow: boolean) {
  const was = useRef(open);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open === was.current) return;
    was.current = open;
    const here = document.activeElement;
    if (open) {
      opener.current = here instanceof HTMLElement && here !== document.body && !here.closest("#details") ? here : null;
      if (narrow) document.querySelector<HTMLElement>('#details [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
      return;
    }
    if (!here?.closest("#details")) return;
    (opener.current?.isConnected ? opener.current : document.getElementById("call-open") ?? document.getElementById("identity"))?.focus();
  }, [open, narrow]);
}

function Panes({ bot }: { bot: Bot }) {
  const layout = useLayout();
  const { narrow, rail, single, compact, detailsOpen, sidebarOpen } = layout;
  const widths = usePaneWidths();
  const resizable = !narrow && !compact;
  useSidebarFocus(layout);
  useDetailsFocus(detailsOpen, narrow);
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
      <aside className="sidebar" id="sidebar" aria-label="Bots" style={resizable ? paneStyle(widths.sidebar) : undefined} inert={single && !sidebarOpen}>
        <Sidebar />
        {resizable && <PaneEdge {...widths.sidebar} />}
      </aside>
      <MeetingProvider botId={bot.id}>
        <Chat bot={bot} />
        <PagePanel botId={bot.id} />
        <ArtifactPanel botId={bot.id} />
        <aside className="details" id="details" aria-label="Bot details" style={!narrow ? paneStyle(widths.details) : undefined} inert={!detailsOpen}>
          <Details bot={bot} />
          {!narrow && detailsOpen && <PaneEdge {...widths.details} />}
        </aside>
      </MeetingProvider>
      <button className="scrim" data-action="close-panes" aria-label="Close panel" tabIndex={-1} onClick={closePanes} />
    </div>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { ACTION_LIMIT } from "../../core/browser/store";
import { PAGE_KEYS, type BrowserAction, type BrowserView, type ShownPage } from "../../core/browser/types";
import type { Bot } from "../../core/types";
import { isNative } from "../../native/bridge";
import { browser, useBrowser } from "../../ui/browser";
import { openDialog } from "../../ui/overlay-state";
import { useLayout } from "../../ui/session";
import { Icon } from "../Icon";
import { Empty } from "./LibraryNotice";

const LINE_PX = 16;
const MOST_CLICKS = 3;

const within = (distance: number) => Math.max(-ACTION_LIMIT, Math.min(ACTION_LIMIT, distance));

function placeOf({ clientX, clientY, currentTarget }: { clientX: number; clientY: number; currentTarget: EventTarget | null }, { width, height }: ShownPage) {
  const box = (currentTarget as HTMLElement).getBoundingClientRect();
  return { x: ((clientX - box.left) / box.width) * width, y: ((clientY - box.top) / box.height) * height };
}

/** The picture of the page. A clear text field covers it, so that what the user types arrives as text, from any keyboard layout, input method or paste. */
function Screen({ page }: { page: ShownPage }) {
  const field = useRef<HTMLTextAreaElement>(null);
  /* The webview shows a new picture a moment after it gets one, and a click is for the one on the screen. */
  const shown = useRef(page);
  const act = (action: BrowserAction) => browser.act(action, shown.current.page);

  /* React listens for the wheel passively, and then the panel would scroll as well. */
  useEffect(() => {
    const target = field.current;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : 1;
      browser.act({ kind: "scroll", ...placeOf(event, shown.current), deltaX: within(event.deltaX * unit), deltaY: within(event.deltaY * unit) }, shown.current.page);
    };
    target?.addEventListener("wheel", onWheel, { passive: false });
    return () => target?.removeEventListener("wheel", onWheel);
  }, []);

  const type = () => {
    const text = field.current?.value;
    if (!field.current || !text) return;
    field.current.value = "";
    act({ kind: "text", text });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const key = PAGE_KEYS.find((each) => each === event.key);
    const isLeaving = key === "Tab" && event.shiftKey;
    if (!key || isLeaving || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    act({ kind: "key", key });
  };

  return (
    <>
      <div className="browser-screen" style={{ aspectRatio: `${page.width} / ${page.height}` }}>
        <img src={`data:image/jpeg;base64,${page.image}`} alt="" draggable={false} onLoad={() => (shown.current = page)} />
        <textarea
          ref={field}
          data-input="browser-page"
          aria-label={`Page: ${page.title || page.url}`}
          aria-describedby="browser-keys"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          onClick={(event: MouseEvent<HTMLElement>) =>
            act({ kind: "click", ...placeOf(event, shown.current), count: Math.min(MOST_CLICKS, Math.max(1, event.detail)) })
          }
          onKeyDown={onKeyDown}
          onInput={({ nativeEvent }) => {
            if (!(nativeEvent as InputEvent).isComposing) type();
          }}
          onCompositionEnd={type}
          onDrop={(event) => event.preventDefault()}
        />
      </div>
      <p className="browser-keys" id="browser-keys">Your keys go to this page. Shift+Tab leaves it.</p>
    </>
  );
}

function AddressBar({ view, onEnlarge }: { view: BrowserView; onEnlarge?: (() => void) | undefined }) {
  const page = view.kind === "page" ? view : null;
  const [draft, setDraft] = useState<string | null>(null);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft?.trim()) return;
    browser.open(draft);
    setDraft(null);
  };
  return (
    <div className="browser-bar">
      <button className="browser-back" data-action="browser-back" aria-label="Back" disabled={!page?.canGoBack} onClick={() => browser.act({ kind: "back" })}>
        <Icon name="chevronRight" size={14} />
      </button>
      <button data-action="browser-forward" aria-label="Forward" disabled={!page?.canGoForward} onClick={() => browser.act({ kind: "forward" })}>
        <Icon name="chevronRight" size={14} />
      </button>
      <button data-action="browser-reload" aria-label="Reload" disabled={!page} onClick={() => browser.act({ kind: "reload" })}>
        <Icon name="refresh" size={14} />
      </button>
      <form onSubmit={onSubmit}>
        <input
          data-input="browser-address"
          aria-label="Web address"
          placeholder="Type an address"
          value={draft ?? page?.url ?? ""}
          autoComplete="off"
          spellCheck={false}
          onFocus={({ currentTarget }) => currentTarget.select()}
          onChange={({ currentTarget }) => setDraft(currentTarget.value)}
          onBlur={() => setDraft(null)}
        />
      </form>
      {onEnlarge && (
        <button data-action="browser-enlarge" aria-label="Show the page larger" disabled={!page} onClick={onEnlarge}>
          <Icon name="expand" size={14} />
        </button>
      )}
    </div>
  );
}

function LiveView({ bot, onEnlarge }: { bot: Bot; onEnlarge?: () => void }) {
  const { view, loading, trouble } = useBrowser();
  if (view.kind === "waiting") return <p className="library-none" role="status">Waiting for agentd…</p>;
  if (view.kind === "missing") {
    return (
      <Empty title="No Chromium on this computer" icon="globe">
        <p>Install Chromium or Google Chrome, then restart agentd. After that, {bot.name} can read web pages.</p>
      </Empty>
    );
  }
  return (
    <div className="browser" aria-busy={loading}>
      <AddressBar view={view} onEnlarge={onEnlarge} />
      {trouble && <p className="browser-trouble" role="alert">{trouble}</p>}
      {view.kind === "page" ? (
        <Screen page={view} />
      ) : (
        <Empty title={loading ? "Opening the page" : "No page is open"} icon="globe">
          <p>Pages that {bot.name} opens show up here, and you can use them too.</p>
        </Empty>
      )}
    </div>
  );
}

function onVisibilityChange(run: () => void) {
  document.addEventListener("visibilitychange", run);
  return () => document.removeEventListener("visibilitychange", run);
}

function FollowedBrowser({ bot }: { bot: Bot }) {
  const { detailsOpen } = useLayout();
  const isWindowShown = useSyncExternalStore(onVisibilityChange, () => !document.hidden);
  const isShown = detailsOpen && isWindowShown;
  useEffect(() => (isShown ? browser.watch(bot.id) : undefined), [bot.id, isShown]);
  const enlarge = () => openDialog({ className: "dialog-browser", label: `The browser of ${bot.name}`, body: <LiveView bot={bot} /> });
  return <LiveView bot={bot} onEnlarge={enlarge} />;
}

export function Browser({ bot }: { bot: Bot }) {
  if (isNative) return <FollowedBrowser key={bot.id} bot={bot} />;
  return (
    <Empty title="The browser needs the desktop app" icon="globe">
      <p>There, you see the pages that {bot.name} opens and can use them too.</p>
    </Empty>
  );
}

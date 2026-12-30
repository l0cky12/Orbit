import type { ComponentType, FormEvent, KeyboardEvent, ReactNode } from "react";
import { Avatar } from "../components/Avatar";
import { Transcript, useFill } from "../components/chat/Chat";
import { Composer } from "../components/chat/Composer";
import { useScrolling } from "../components/chat/scrolling";
import { StatusLine } from "../components/chat/StatusLine";
import { Caps } from "../components/dialogs/Caps";
import { Icon } from "../components/Icon";
import { PickerTrigger } from "../components/models/PickerTrigger";
import { NoProvider, useNoProvider } from "../components/onboarding/SetupBars";
import type { Bot } from "../core/types";
import { cx } from "../lib/cx";
import { sendMessage, writeMessage } from "../ui/actions";
import { openMenu } from "../ui/overlay-state";
import { useItems, useMood, useStatus, useView, useWorld } from "../ui/session";
import { shell, type QuickLayout } from "./bridge";
import { chooseBot, lastExchange, listed, openInOrbit, quickLayout, setTalking, stepBot, useTalking } from "./quick-chat";

interface BotProps {
  readonly bot: Bot;
}

function Thread({ bot, whole = false }: BotProps & { whole?: boolean }) {
  const all = useItems(bot.id);
  const items = whole ? all : lastExchange(all);
  const ready = useWorld((world) => world.conversations[bot.id]?.phase === "ready");
  const status = useStatus(bot.id);
  useScrolling({ botId: bot.id, items: all, ready, status, dockKey: "quick" });
  return (
    <div className="quick-thread">
      <Transcript bot={bot} items={items} />
      {ready && items.length === 0 && <p className="quick-empty">No messages with {bot.name} yet</p>}
    </div>
  );
}

const Dock = ({ bot }: BotProps) => (
  <div className="dock" id="dock">
    <StatusLine bot={bot} />
    <Composer bot={bot} mode="idle" alwaysShowSend />
  </div>
);

const Corner = () => (
  <span className="quick-corner">
    <button className="quick-button" aria-label="Open in Skydocked" onClick={openInOrbit}>
      <Icon name="expand" size={15} />
    </button>
    <button className="quick-button" aria-label="Close" onClick={() => void shell.hideQuickChat()}>
      <Icon name="close" size={15} />
    </button>
  </span>
);

const useBots = () => listed(useWorld((world) => world.bots));

const Face = ({ bot, size }: BotProps & { size: string }) => <Avatar bot={bot} size={size} state={useMood(bot)} key={bot.id} />;

function PaletteRow({ bot, chosen }: BotProps & { chosen: boolean }) {
  const status = useStatus(bot.id);
  return (
    <button className="palette-row" id={`quick-${bot.id}`} role="option" aria-selected={chosen} tabIndex={-1} onClick={() => chooseBot(bot.id)}>
      <Face bot={bot} size="28px" />
      <span>
        <b>{bot.name}</b>
        <small>{status?.label ?? bot.preview}</small>
      </span>
    </button>
  );
}

const Hint = ({ keys, children }: { keys: readonly string[]; children: ReactNode }) => (
  <span>
    <Caps keys={keys} /> {children}
  </span>
);

function Palette({ bot }: BotProps) {
  const bots = useBots();
  const talking = useTalking();
  const draft = useView((v) => v.drafts[bot.id] ?? "");
  const line = draft.replaceAll("\n", " ");
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim()) return;
    sendMessage(draft);
    setTalking(true);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    if (talking) setTalking(false);
    else stepBot(event.key === "ArrowDown" ? 1 : -1);
  };
  return (
    <>
      <form className="palette-field" onSubmit={onSubmit}>
        <Face bot={bot} size="26px" />
        <input
          id="composer-input"
          role="combobox"
          aria-label="Message"
          aria-expanded={!talking}
          aria-controls="quick-bots"
          aria-activedescendant={talking ? undefined : `quick-${bot.id}`}
          autoComplete="off"
          placeholder={`Ask ${bot.name}`}
          value={line}
          onChange={({ target: { value } }) => writeMessage(bot.id, value.startsWith(line) ? draft + value.slice(line.length) : value)}
          onKeyDown={onKeyDown}
        />
        <PickerTrigger />
      </form>
      {talking ? (
        <>
          <Thread bot={bot} />
          <StatusLine bot={bot} />
        </>
      ) : (
        <div className="palette-list scrolls" id="quick-bots" role="listbox" aria-label="Bots">
          {bots.map((each) => <PaletteRow bot={each} chosen={each.id === bot.id} key={each.id} />)}
        </div>
      )}
      <footer className="quick-keys">
        <Hint keys={["↑", "↓"]}>Choose Bot</Hint>
        <Hint keys={["Enter"]}>Send</Hint>
        <Hint keys={["Ctrl", "O"]}>Open Skydocked</Hint>
        <Hint keys={["Esc"]}>Close</Hint>
      </footer>
    </>
  );
}

function Picker({ bot }: BotProps) {
  const entries = useBots().map((each) => ({ label: each.name, checked: each.id === bot.id, run: () => chooseBot(each.id) }));
  return (
    <button className="quick-picker" aria-haspopup="menu" onClick={({ currentTarget }) => openMenu(currentTarget, entries, { width: 200 })}>
      <b>{bot.name}</b>
      <Icon name="chevronDown" size={13} />
    </button>
  );
}

const Panel = ({ bot }: BotProps) => (
  <>
    <header className="quick-head">
      <Face bot={bot} size="24px" />
      <Picker bot={bot} />
      <Corner />
    </header>
    <Thread bot={bot} whole />
    <Dock bot={bot} />
  </>
);

function Card({ bot }: BotProps) {
  const status = useStatus(bot.id);
  return (
    <>
      <header className="quick-card-head">
        <Face bot={bot} size="44px" />
        <div>
          <Picker bot={bot} />
          <StatusLine bot={bot} />
          {!status && <small>Ready</small>}
        </div>
        <Corner />
      </header>
      <Thread bot={bot} />
      <div className="dock" id="dock">
        <Composer bot={bot} mode="idle" alwaysShowSend />
      </div>
    </>
  );
}

const Chip = ({ bot, chosen }: BotProps & { chosen: boolean }) => {
  const status = useStatus(bot.id);
  return (
    <button className="quick-chip" aria-pressed={chosen} onClick={() => chooseBot(bot.id)}>
      <Face bot={bot} size="20px" />
      <b>{bot.name}</b>
      {status && <small>{status.label}</small>}
    </button>
  );
};

const Strip = ({ bot }: BotProps) => (
  <>
    <header className="quick-chips">
      <nav aria-label="Bots">{useBots().map((each) => <Chip bot={each} chosen={each.id === bot.id} key={each.id} />)}</nav>
      <Corner />
    </header>
    <Thread bot={bot} />
    <Dock bot={bot} />
  </>
);

const LAYOUTS: Readonly<Record<QuickLayout, ComponentType<BotProps>>> = { palette: Palette, panel: Panel, card: Card, strip: Strip };

export function QuickChat({ bot }: BotProps) {
  const layout = quickLayout ?? "palette";
  const Layout = LAYOUTS[layout];
  const noProvider = useNoProvider(bot);
  return (
    <main className={cx("chat quick", `is-${layout}`)} id="chat" style={useFill(bot)}>
      <Layout bot={bot} />
      {noProvider && <NoProvider onOpen={() => void shell.openProviderSettings()} />}
    </main>
  );
}

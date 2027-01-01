import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ApprovalItem, Bot, Item } from "../../core/types";
import type { CallStatus } from "../../core/voice/call";
import { cx } from "../../lib/cx";
import { useBodyAttr } from "../../lib/body-attr";
import { isNative } from "../../native/bridge";
import { endVoiceChat, toggleMute } from "../../ui/actions";
import { useItems, useView, useWorld } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { outline } from "../avatar-shapes";
import { Content } from "../chat/Messages";
import { openVoiceMenu } from "../details/VoicePicker";
import { Icon } from "../Icon";
import { useCallMotion, type CallState } from "./call-motion";
import { foldCall, openCall, useCallPlace, useChatFrame } from "./call-stage";

const STATES: Readonly<Record<CallStatus, CallState>> = {
  Connecting: "connecting",
  Listening: "listening",
  "Hearing you": "hearing",
  Thinking: "thinking",
  Speaking: "speaking",
  "Still working": "thinking",
  "Review in chat": "waiting",
};

interface CallProps {
  readonly bot: Bot;
  readonly state: CallState;
  readonly muted: boolean;
  readonly words: string;
}

const Words = ({ children }: { children: string }) => <span className="call-words" role="status">{children}</span>;

/** The name stays the same for a screen reader, which hears the state as pressed. The eye reads it from the word. */
const MuteButton = ({ muted, className, children }: { muted: boolean; className: string; children?: ReactNode }) => (
  <button type="button" className={className} data-action="voice-mute" aria-pressed={muted} aria-label="Mute" title={`${muted ? "Unmute" : "Mute"} (Ctrl D)`} onClick={toggleMute}>
    <Icon name={muted ? "micOff" : "mic"} size={className === "call-key" ? 20 : 17} />
    {children}
  </button>
);

const muteWord = (muted: boolean) => (muted ? "Muted" : "Mute");

const EndButton = ({ className }: { className: string }) => (
  <button type="button" className={`${className} is-end`} data-action="voice-end" aria-label="End voice chat" title="End call" onClick={endVoiceChat}>
    <Icon name="close" size={className === "call-key" ? 20 : 15} />
  </button>
);

function Pill({ bot, state, muted, words, inView }: CallProps & { inView: boolean }) {
  return (
    <div className="call-pill">
      <canvas className="call-wave" aria-hidden="true" />
      <Words>{words}</Words>
      {state === "waiting" && !inView ? (
        <button type="button" id="call-open" className="pill is-solid call-review" data-action="call-open" onClick={() => openCall(bot.id)}>Review</button>
      ) : (
        <button type="button" id="call-open" className="composer-button" data-action="call-open" aria-label={`Open the call with ${bot.name}`} title="Open the call" onClick={() => openCall(bot.id)}>
          <Icon name="expand" size={16} />
        </button>
      )}
      <MuteButton muted={muted} className="call-mute"><span>{muteWord(muted)}</span></MuteButton>
      <EndButton className="composer-button" />
    </div>
  );
}

function Clock() {
  const since = useView((v) => v.callSince);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (since === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  if (since === null) return null;
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return <span className="call-clock" role="timer" aria-label="Call length">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</span>;
}

const isOpenQuestion = (item: Item): item is ApprovalItem => item.kind === "approval" && (item.state === "open" || item.state === "processing");

function Stage({ bot, state, muted, words, question }: CallProps & { question: ApprovalItem | undefined }) {
  return (
    <div className="call-stage">
      <header>
        <Clock />
        <button type="button" className="round" data-action="call-fold" aria-label="Back to the chat" title="Back to the chat" onClick={foldCall}>
          <Icon name="shrink" size={16} />
        </button>
      </header>
      <div className="call-scene">
        <Words>{words}</Words>
        {question && <div className="call-question"><Content item={question} botId={bot.id} /></div>}
        {state === "waiting" && !question && <button type="button" className="pill" data-action="call-show-chat" onClick={foldCall}>Show the chat</button>}
      </div>
      <footer>
        <div><MuteButton muted={muted} className="call-key" /><span aria-hidden="true">{muteWord(muted)}</span></div>
        <div><EndButton className="call-key" /><span aria-hidden="true">End</span></div>
        {isNative && <div>
          <button type="button" className="call-key" data-action="call-voice" aria-label="Change voice" aria-haspopup="dialog" onClick={({ currentTarget }) => openVoiceMenu(currentTarget, bot)}>
            <Icon name="gear" size={20} />
          </button>
          <span aria-hidden="true">Voice</span>
        </div>}
      </footer>
    </div>
  );
}

function Island({ bot, inDialog }: { bot: Bot; inDialog: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  const island = useRef<HTMLDivElement>(null);
  const muted = useView((v) => v.voiceMuted);
  const status = useView((v) => v.callStatus);
  const offline = useView((v) => v.voiceChat?.mode === "offline");
  const { inView, isStage: isOpen } = useCallPlace();
  // A dialog draws the island anew. It arrives with a motion only when the call begins.
  const [isNew] = useState(status === "Connecting");
  const isStage = isOpen && !inDialog;
  // The stage hides the chat, so it shows the oldest question that still waits there.
  const question = useItems(bot.id).find(isOpenQuestion);
  const doing = status ? STATES[status] : "listening";
  // Muting stops the microphone and not the Bot, so the island goes on to show what the Bot does.
  const state = muted && (doing === "listening" || doing === "hearing") ? "muted" : doing;
  const word = state === "muted" ? "Muted" : state === "waiting" && isStage && question ? "Needs your OK" : status || "Simulated";
  const words = offline ? `Offline · ${word}` : word;
  useChatFrame(layer, inDialog);
  useCallMotion(island, state);
  useBodyAttr("data-call-island", true);
  useBodyAttr("data-call-island-home", inView);
  useBodyAttr("data-call-island-stage", isStage);

  const wasStage = useRef(isStage);
  useLayoutEffect(() => {
    if (wasStage.current === isStage) return;
    wasStage.current = isStage;
    // The button that was pressed is gone. Keep the keyboard in the call, unless it is already elsewhere.
    const here = document.activeElement;
    if (!here || here === document.body || here.closest("[inert]")) island.current?.focus({ preventScroll: true });
  }, [isStage]);

  const props = { bot, state, muted, words };
  return (
    <div className={cx("call-layer", inDialog && "is-in-dialog")} ref={layer}>
      <div
        ref={island}
        className={cx("call-island on-black", isNew && "is-new", isStage && "is-stage", isStage && question && "has-question", inView && "is-home")}
        role="group"
        tabIndex={-1}
        aria-label={`Call with ${bot.name}`}
        data-state={state}
        style={cssVars({ "--tone": `var(--bot-${bot.color})` })}
        onClick={({ target }) => {
          if (!isStage && target instanceof Element && !target.closest("button")) openCall(bot.id);
        }}
        onKeyDown={(event) => {
          if (!isStage || event.key !== "Escape") return;
          event.stopPropagation();
          foldCall();
        }}
      >
        <span className="call-face" aria-hidden="true">
          <svg className="call-echo" viewBox="0 0 100 100"><path d={outline(bot.shape)} /></svg>
          <Avatar bot={bot} size="148px" state={state === "thinking" ? "thinking" : "idle"} mouth />
          <i className="call-badge">{state === "muted" ? <Icon name="micOff" size={18} /> : "!"}</i>
        </span>
        {isStage ? <Stage {...props} question={question} /> : <Pill {...props} inView={inView} />}
      </div>
    </div>
  );
}

export function CallIsland({ inDialog = false }: { inDialog?: boolean }) {
  const botId = useView((v) => v.voiceChat?.botId);
  const bot = useWorld((world) => world.bots.find(({ id }) => id === botId));
  return bot ? <Island bot={bot} inDialog={inDialog} /> : null;
}

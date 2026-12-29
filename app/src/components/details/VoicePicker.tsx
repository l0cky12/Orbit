import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Bot } from "../../core/types";
import { hostedOf, sameVoice, sourceNames, troubleWith, type CatalogVoice, type VoiceSource } from "../../core/voice/voices";
import { cx } from "../../lib/cx";
import { useStore } from "../../lib/store";
import {
  findVoices, giveVoice, keyOfVoice, lookAgainAt, playSample, sample, setSpeed, stopSample, useFound, useReadyVoices, troubleOfBot, useVoiceOf, voiceOfBot,
} from "../../ui/bot-voices";
import { closeDialog, closeMenus, openDialog, openMenu, toast, topDialog, type Anchor } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { useView, useWorld } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { openSettings } from "../dialogs/settings";
import { Icon } from "../Icon";
import { keepTabInside } from "../overlays/keep-tab-inside";
import "./voices.css";

const SPEEDS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
const SHOWN_BOTS = 3;
/** As many voices as the picker shows without a scroll. */
const FILTER_FROM = 8;

/** Three looks to compare. One of them stays, so remove this list with the other two. */
export type PickerLook = "grid" | "list" | "panel";
export const pickerLook: PickerLook = params.voices === "b" ? "list" : params.voices === "c" ? "panel" : "grid";

function Speed({ bot }: { bot: Bot }) {
  const { speed } = bot.voice;
  const last = SPEEDS.length - 1;
  const at = SPEEDS.findIndex((each) => each >= speed - 0.001);
  const shown = at < 0 ? last : at;
  return (
    <label className="voice-speed">
      <span>Speed</span>
      <input
        type="range" min="0" max={last} value={shown} aria-label="Speed" aria-valuetext={`${speed.toFixed(1)} times`}
        style={cssVars({ "--at": `${(shown / last) * 100}%` })}
        onChange={(event) => setSpeed(bot, SPEEDS[event.target.valueAsNumber] ?? 1)}
      />
      <output>{`${speed.toFixed(1)}x`}</output>
    </label>
  );
}

const usedBy = (bots: readonly Bot[]) => (bots.length ? `, used by ${bots.map(({ name }) => name).join(", ")}` : "");

function Users({ bots }: { bots: readonly Bot[] }) {
  if (!bots.length) return null;
  return (
    <span className="voice-users" aria-hidden="true" title={bots.map(({ name }) => name).join(", ")}>
      {bots.slice(0, SHOWN_BOTS).map((bot) => <Avatar key={bot.id} bot={bot} size="16px" />)}
      {bots.length > SHOWN_BOTS && <small>+{bots.length - SHOWN_BOTS}</small>}
    </span>
  );
}

interface CardProps {
  readonly bot: Bot;
  readonly voice: CatalogVoice;
  readonly users: readonly Bot[];
  readonly chosen: boolean;
  /** The one card that Tab reaches. The arrow keys go to the others. */
  readonly reachable: boolean;
  readonly onPicked: () => void;
}
function Card({ bot, voice, users, chosen, reachable, onPicked }: CardProps) {
  const key = keyOfVoice(voice);
  const playing = useStore(sample, (state) => state.playing === key);
  const loading = useStore(sample, (state) => state.playing === key && !state.started);
  const calling = useView((v) => v.voiceChat);
  const label = sourceNames[voice.source] + (voice.accent ? ` · ${voice.accent}` : "");
  const tabIndex = reachable ? 0 : -1;
  return (
    <div className={cx("voice-card", chosen && "is-chosen")} data-voice={key}>
      <button
        className="voice-pick" tabIndex={tabIndex} aria-pressed={chosen}
        aria-label={`${voice.name}${voice.note && `, ${voice.note}`}, ${label}${usedBy(users)}`}
        onClick={() => {
          giveVoice(bot, voice);
          onPicked();
        }}
      >
        <b title={voice.name}>{voice.name}</b>
        <small className="voice-note">{voice.note}</small>
        <small className="voice-source">{label}</small>
      </button>
      <Users bots={users} />
      <button
        className={cx("voice-play", loading && "is-loading")} tabIndex={tabIndex} disabled={calling}
        aria-label={playing ? `Stop the sample of ${voice.name}` : `Play a sample of ${voice.name}`}
        onClick={() => (playing ? stopSample() : playSample(voice, bot.voice.speed))}
      >
        <Icon name={playing ? "stop" : "play"} size={14} />
      </button>
    </div>
  );
}

const STEPS: Readonly<Record<string, readonly [across: number, down: number]>> = {
  ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1],
};

/** Moves between the cards and stays on the same button, so Play follows Play. */
function moveInGrid(event: KeyboardEvent<HTMLElement>, reach: (key: string) => void) {
  const from = event.target instanceof HTMLElement ? event.target : null;
  const card = from?.closest<HTMLElement>("[data-voice]");
  if (!from || !card) return;
  const cards = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-voice]")];
  const at = cards.indexOf(card);
  const step = STEPS[event.key];
  const columns = Math.max(1, cards.filter(({ offsetTop }) => offsetTop === card.offsetTop).length);
  const to = event.key === "Home" ? 0 : event.key === "End" ? cards.length - 1 : step ? at + step[0] + step[1] * columns : -1;
  if (!step && event.key !== "Home" && event.key !== "End") return;
  event.preventDefault();
  event.stopPropagation();
  const next = cards[to];
  if (!next?.dataset.voice) return;
  reach(next.dataset.voice);
  next.querySelector<HTMLElement>(from.classList.contains("voice-play") ? ".voice-play:enabled" : ".voice-pick")?.focus();
}

const goToSettings = () => {
  closeMenus();
  if (topDialog()) closeDialog();
  openSettings("voice", "read-aloud");
};

const NoVoices = () => (
  <div className="voice-none">
    <p>No voice is ready yet. Download one, or add the key of an online service.</p>
    <button className="pill is-solid" data-action="voice-settings" onClick={goToSettings}>Open Voice settings</button>
  </div>
);

export function VoicePicker({ botId, look = pickerLook, reason, onPicked = () => {} }: {
  botId: string; look?: PickerLook; reason?: string | undefined; onPicked?: () => void;
}) {
  const bot = useWorld((world) => world.bots.find(({ id }) => id === botId));
  return bot ? <Picker bot={bot} look={look} reason={reason} onPicked={onPicked} /> : null;
}

function Picker({ bot, look, reason, onPicked }: { bot: Bot; look: PickerLook; reason?: string | undefined; onPicked: () => void }) {
  const bots = useWorld((world) => world.bots);
  const prefs = useView((v) => v.prefs);
  const voices = useReadyVoices();
  const { packs } = useFound();
  const chosen = useVoiceOf(bot);
  const [only, setOnly] = useState<VoiceSource | null>(null);
  const [reached, setReached] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    findVoices();
    return stopSample;
  }, []);
  const users = useMemo(() => {
    const byVoice = new Map<string, Bot[]>();
    for (const each of bots) {
      if (each.hidden) continue;
      const key = keyOfVoice(voiceOfBot(each));
      byVoice.set(key, [...(byVoice.get(key) ?? []), each]);
    }
    return byVoice;
  }, [bots, prefs]);
  const sources = [...new Set(voices.map(({ source }) => source))];
  const shown = only && sources.includes(only) ? voices.filter(({ source }) => source === only) : voices;
  const chosenIndex = shown.findIndex((voice) => sameVoice(voice, chosen));
  const reachable = shown.find((voice) => keyOfVoice(voice) === reached) ?? shown[Math.max(0, chosenIndex)];
  const isListed = chosenIndex >= 0;
  useLayoutEffect(() => {
    grid.current?.querySelector(".is-chosen")?.scrollIntoView({ block: "nearest" });
  }, [isListed, only]);
  if (packs === null && !voices.length) return <><Speed bot={bot} /><p className="voice-none" role="status">Looking for voices…</p></>;
  if (!voices.length) return <NoVoices />;
  const card = (voice: CatalogVoice) => {
    const key = keyOfVoice(voice);
    return <Card key={key} bot={bot} voice={voice} users={users.get(key) ?? []} chosen={sameVoice(voice, chosen)} reachable={voice === reachable} onPicked={onPicked} />;
  };
  return (
    <div className={`voice-picker is-${look}`} onKeyDown={(event) => { if (keepTabInside(event)) event.preventDefault(); }}>
      {reason && <p className="voice-reason" role="alert">{reason}</p>}
      <Speed bot={bot} />
      {sources.length > 1 && voices.length > FILTER_FROM && !params.plain && (
        <div className="voice-filters" role="group" aria-label="Show voices from">
          {[null, ...sources].map((source) => (
            <button key={source ?? "all"} className="filter" aria-pressed={source === only} onClick={() => setOnly(source)}>
              {source ? sourceNames[source] : "All"}
            </button>
          ))}
        </div>
      )}
      <div className="voice-grid scrolls" role="group" aria-label={`Voices for ${bot.name}`} ref={grid} onKeyDown={(event) => moveInGrid(event, setReached)}>
        {shown.map(card)}
      </div>
      {voices.some(({ source }) => hostedOf(source)) && <p className="voice-cost">Online samples use your account the first time you play them.</p>}
    </div>
  );
}

const PICKER_WIDTH: Readonly<Record<PickerLook, number>> = { grid: 316, list: 340, panel: 316 };
export const openVoiceMenu = (anchor: Anchor, bot: Bot, look: PickerLook = pickerLook === "panel" ? "grid" : pickerLook) =>
  openMenu(anchor, [{ body: <VoicePicker botId={bot.id} look={look} /> }], {
    side: "end", width: PICKER_WIDTH[look], className: "menu-voices", dialogLabel: `Voice of ${bot.name}`,
  });

/** A voice can go away while it speaks. Everything else that went wrong is only said. */
export async function voiceFailed(bot: Bot, trouble: string) {
  await lookAgainAt(voiceOfBot(bot).source);
  const why = troubleOfBot(bot);
  if (why) askForVoice(bot, why);
  else toast(trouble);
}

/** Says why a Bot cannot speak and asks for another voice. */
export function askForVoice(bot: Bot, reason: string) {
  findVoices();
  openDialog({
    className: "dialog-voices", title: `Choose a voice for ${bot.name}`,
    body: <Asked bot={bot} reason={reason} />,
  });
}

function Asked({ bot, reason }: { bot: Bot; reason: string }) {
  const found = useFound();
  const chosen = useVoiceOf(useWorld((world) => world.bots.find(({ id }) => id === bot.id)) ?? bot);
  const isFixed = !sameVoice(chosen, voiceOfBot(bot)) && !troubleWith(chosen, found);
  return (
    <div className="voices-asked">
      <VoicePicker botId={bot.id} look="grid" reason={isFixed ? undefined : reason} />
      <div className="dialog-actions">
        <button className="pill is-quiet" onClick={goToSettings}>Voice settings</button>
        <button className="pill is-solid" onClick={closeDialog}>{isFixed ? "Done" : "Not now"}</button>
      </div>
    </div>
  );
}

import { cx } from "../../lib/cx";
import { isNative } from "../../native/bridge";
import { endVoiceChat, toggleMute } from "../../ui/actions";
import { useView, useWorld } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { openVoiceMenu } from "../details/VoicePicker";
import { Icon } from "../Icon";

const BARS = Array.from({ length: 12 }, (_, i) => (0.25 + 0.75 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6))).toFixed(2));

const Wave = () => (
  <span className="wave" aria-hidden="true">
    {BARS.map((height, i) => <i style={cssVars({ "--i": String(i), "--h": height })} key={i} />)}
  </span>
);

/** Muting stops the microphone and not the Bot, so both show. */
function statusOf(status: string, muted: boolean) {
  if (!muted) return status || "Simulated voice chat";
  return ["", "Listening", "Hearing you"].includes(status) ? "Muted" : `Muted · ${status}`;
}

export function CallBar() {
  const call = useView((v) => v.voiceChat);
  const bot = useWorld((world) => call && world.bots.find(({ id }) => id === call.botId));
  const muted = useView((v) => v.voiceMuted);
  const status = useView((v) => v.callStatus);
  if (!call || !bot) return null;
  return (
    <div className={cx("call-bar", muted && "is-muted")} role="group" aria-label={`Call with ${bot.name}`}>
      <Avatar bot={bot} size="28px" state={muted && status !== "Speaking" ? "idle" : "speaking"} />
      <span className="call-name">{bot.name}</span>
      <Wave />
      <small className="composer-note" role="status">{call.mode === "offline" && "Offline · "}{statusOf(status, muted)}</small>
      {isNative && <button type="button" className="composer-button" data-action="call-voice" aria-label="Change voice" title="Change voice" aria-haspopup="dialog" onClick={({ currentTarget }) => openVoiceMenu(currentTarget, bot)}>
        <Icon name="gear" size={17} />
      </button>}
      <button type="button" className="call-mute" data-action="voice-mute" aria-pressed={muted} data-tip={`${muted ? "Unmute" : "Mute"} your microphone  Ctrl D`} data-tip-end="" onClick={toggleMute}>
        <Icon name={muted ? "micOff" : "mic"} size={16} />
        {muted ? "Muted" : "Mute"}
      </button>
      <button type="button" className="composer-button is-end" data-action="voice-end" aria-label="End voice chat" title="End call" onClick={endVoiceChat}>
        <Icon name="close" size={15} />
      </button>
    </div>
  );
}

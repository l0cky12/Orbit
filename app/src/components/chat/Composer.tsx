import { openLocalVoices } from "../dialogs/local-voices";
import { isNative } from "../../native/bridge";
import { useEffect, useLayoutEffect, type FormEvent, type KeyboardEvent } from "react";
import type { Bot } from "../../core/types";
import { cloudNameOf } from "../../core/voice/config";
import { cx } from "../../lib/cx";
import { useStore } from "../../lib/store";
import { dictationLevels } from "../../native/dictation";
import {
  cancelDictation, endVoiceChat, finishDictation, startDictation, startVoiceChat, toggleMute, writeMessage,
} from "../../ui/actions";
import { hangUp } from "../../ui/call";
import { useItems, useView, view } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { Icon } from "../Icon";
import { PickerTrigger } from "../models/PickerTrigger";
import { keepEndAboveFiles, onPasteFiles, sendWithFiles, useFileDrop, usePending } from "./attachments";
import { PendingFiles } from "./AttachmentViews";
import { ChatFollowUpList, useChatFollowUps } from "./ChatFollowUps";
import { useSelection } from "./use-selection";
import { fitComposer } from "./fit-composer";
import { openComposerMenu } from "./menus";
import { SlashMenu, useSlashMenu } from "./SlashMenu";

export type ComposerMode = "voice" | "dictate" | "idle";

const BARS = Array.from({ length: 72 }, (_, i) => (0.25 + 0.75 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6))).toFixed(2));

const Wave = () => (
  <span className="wave" aria-hidden="true">
    {BARS.map((height, i) => <i style={cssVars({ "--i": String(i), "--h": height })} key={i} />)}
  </span>
);

function DictationWave() {
  const history = useStore(dictationLevels, (levels) => levels.history);
  return (
    <span className="wave" aria-hidden="true">
      {history.map((rms, i) => {
        // Show speech between -54 and -12 dBFS. Quieter samples stay dots.
        const level = Math.max(0, Math.min(1, (20 * Math.log10(rms) + 54) / 42));
        return <i key={i} style={{ height: 2.5 + level * 19.5 }} />;
      })}
    </span>
  );
}

export function Composer({ bot, mode }: { bot: Bot; mode: ComposerMode }) {
  const draft = useView((v) => v.drafts[bot.id] ?? "");
  useSelection(draft, (value) => writeMessage(bot.id, value));
  const spelling = useView((v) => v.prefs.spelling);
  const wordWrap = useView((v) => v.prefs.wordWrap);
  const muted = useView((v) => v.voiceMuted);
  const replyTo = useView((v) => v.replyTo);
  useEffect(() => hangUp, [bot.id]);
  const files = usePending(bot.id);
  const followUps = useChatFollowUps(bot, draft);
  useFileDrop(bot.id);
  useLayoutEffect(fitComposer);
  useLayoutEffect(keepEndAboveFiles, [files.length > 0]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (mode === "idle" && !followUps.isRetry && !followUps.busy) sendWithFiles(bot.id, draft);
  };
  return (
    <>
      {mode === "dictate" && <DictationStatus />}
      <PendingFiles botId={bot.id} files={files} />
      {mode === "idle" && <ChatFollowUpList {...followUps} />}
      {mode === "idle" && followUps.problem && <small className="chat-follow-up-problem" role="alert">{followUps.problem}</small>}
      <form
        className={cx("composer", mode === "idle" && (draft.trim() || files.length > 0) && "has-text", mode === "voice" && muted && "is-muted")}
        id="composer"
        data-mode={mode}
        onSubmit={onSubmit}
        onPaste={(event) => onPasteFiles(bot.id, event)}
      >
        {mode === "voice" ? <VoiceChat bot={bot} muted={muted} /> : (
          <Writing
            dictating={mode === "dictate"} bot={bot} draft={draft} spelling={spelling} wordWrap={wordWrap}
            canSend={!followUps.isRetry && !followUps.busy}
            sendNext={followUps.queue && files.length === 0 && draft.trim() && !replyTo ? () => void followUps.change("enqueue") : undefined}
            sendingNext={followUps.busy}
          />
        )}
      </form>
    </>
  );
}

function Writing({ bot, draft, spelling, wordWrap, dictating, canSend, sendNext, sendingNext }: {
  dictating: boolean; bot: Bot; draft: string; spelling: boolean; wordWrap: boolean; canSend: boolean; sendNext?: (() => void) | undefined; sendingNext: boolean;
}) {
  const asked = useItems(bot.id).some((item) => item.kind === "question" && item.state === "open");
  const slash = useSlashMenu(bot.id, draft);
  const onKeyDown = (event: KeyboardEvent) => {
    if (dictating) return;
    slash.onKeyDown(event);
    if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    if (view.get().prefs.modifierSend && !event.ctrlKey) return;
    event.preventDefault();
    if (!event.repeat && canSend) sendWithFiles(bot.id, draft);
  };
  return (
    <>
      <button
        type="button"
        className="composer-button"
        data-action="composer-menu"
        aria-label="Attach"
        aria-haspopup="menu"
        onClick={({ currentTarget }) => openComposerMenu(currentTarget, bot.id)}
      >
        <Icon name="plus" size={20} />
      </button>
      <textarea
        id="composer-input"
        readOnly={dictating}
        rows={1}
        spellCheck={spelling}
        wrap={wordWrap ? "soft" : "off"}
        aria-label="Message"
        placeholder={asked ? "Type your answer, or talk about something else" : `Message ${bot.name}`}
        value={draft}
        onChange={({ target }) => {
          writeMessage(bot.id, target.value);
          slash.track(target);
        }}
        onKeyDown={onKeyDown}
        {...slash.field}
      />
      {!dictating && slash.menu && <SlashMenu {...slash.menu} />}
      <PickerTrigger />
      {!dictating && sendNext && (
        <button type="button" className="pill is-quiet send-next" data-action="send-next" disabled={sendingNext} onClick={sendNext}>Send next</button>
      )}
      {dictating ? <DictationControls /> : <MessageControls canSend={canSend} />}
    </>
  );
}

const MessageControls = ({ canSend }: { canSend: boolean }) => (
  <>
    <button type="button" className="composer-button" data-action="dictate" aria-label="Dictate" data-tip="Dictate  Ctrl D" onClick={startDictation}>
      <Icon name="mic" size={17} />
    </button>
    <span className="composer-swap">
      <button type="button" className="composer-button is-fill voice-button" data-action="voice-chat" aria-label="Start voice chat" onClick={startVoiceChat}>
        <Icon name="voice" size={17} />
      </button>
      <button type="submit" className="composer-button is-fill send-button" aria-label="Send" disabled={!canSend}>
        <Icon name="arrowUp" size={16} />
      </button>
    </span>
  </>
);

const DICTATION_NOTES = {
  simulated: "Simulated dictation",
  opening: "Opening the microphone",
  listening: "Listening",
  writing: "Writing the text",
  cleaning: "Cleaning up the text",
};

const DictationStatus = () => {
  const recording = useView((v) => v.recording) ?? "simulated";
  const provider = useView((v) => cloudNameOf(v.prefs.voice));
  const place = recording === "listening" ? (provider ? ` for ${provider}` : " on this computer") : "";
  const listening = recording === "listening" || recording === "simulated";
  const note = DICTATION_NOTES[recording] + place;
  return (
    <div className="dictation-status" role="status" title={note}>
      {listening && <DictationWave />}
      <small className="composer-note">{note}</small>
    </div>
  );
};

const DictationControls = () => {
  const processing = useView((v) => v.recording === "writing" || v.recording === "cleaning");
  return (
    <>
      <button
        type="button" className="composer-button" data-action="dictate-done" aria-label="Stop and use dictated text"
        data-tip="Stop and use dictated text  Ctrl D" disabled={processing} onClick={finishDictation}
      />
      <button type="button" className="composer-button" data-action="dictate-cancel" aria-label="Cancel dictation" data-tip="Cancel dictation  Esc" onClick={cancelDictation}>
        <Icon name="close" size={15} />
      </button>
    </>
  );
};

const VoiceChat = ({ bot, muted }: { bot: Bot; muted: boolean }) => {
  const status = useView((v) => v.callStatus);
  const local = useView((v) => (v.prefs.speech ?? "kokoro") === "kokoro");
  const offline = useView((v) => v.prefs.offlineCalls);
  return (
    <>
      <span className="voice-face">
        <Avatar bot={bot} size="28px" state={muted ? "idle" : "speaking"} />
      </span>
      <Wave />
      <small className="composer-note" role="status">{offline && isNative && "Offline · "}{muted ? "Muted" : status || "Simulated voice chat"}</small>
      {isNative && local && <button type="button" className="composer-button" aria-label="Offline voices" title="Offline voices" onClick={() => openLocalVoices()}>
        <Icon name="gear" size={17} />
      </button>}
      <button type="button" className="composer-button" data-action="voice-mute" disabled={status === "Connecting"} aria-pressed={muted} aria-label="Mute" onClick={toggleMute}>
        <Icon name="mic" size={17} />
      </button>
      <button type="button" className="composer-button is-end" data-action="voice-end" aria-label="End voice chat" onClick={endVoiceChat}>
        <Icon name="close" size={15} />
      </button>
    </>
  );
};

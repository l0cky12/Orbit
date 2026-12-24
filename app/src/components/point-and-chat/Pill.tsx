import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon";
import type { Overlay, OverlayState } from "./overlay";
import { canSpeak, hush, keepReadingAloud, listen, readsAloud, speak, type Listening } from "./speech";

const LONGEST_QUESTION = 2000;
const NO_VOICE = "Voice is not available here. Type your question.";
const TALK_KEYS = new Set([" ", "Enter"]);

export type PillActions = Pick<Overlay, "ask" | "clear" | "captureAgain" | "dismiss">;

function useVoice(onQuestion: (question: string) => void, onText: (text: string) => void) {
  const session = useRef<Listening | null>(null);
  const [listening, setListening] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => () => session.current?.cancel(), []);

  const settle = () => {
    session.current = null;
    setListening(false);
  };
  const start = () => {
    if (session.current) return;
    hush();
    setUnavailable(false);
    setListening(true);
    session.current = listen({
      onText,
      onDone(text) {
        settle();
        if (text) onQuestion(text);
      },
      onUnavailable() {
        settle();
        setUnavailable(true);
      },
    });
  };
  return { listening, unavailable, start, stop: () => session.current?.stop(), forgetTrouble: () => setUnavailable(false) };
}

function answerNote({ dropped }: { dropped: number }): string | null {
  if (dropped === 0) return null;
  return dropped === 1 ? "One drawing was not valid and is left out." : `${dropped} drawings were not valid and are left out.`;
}

export function Pill({ state, actions, dock }: { state: OverlayState; actions: PillActions; dock: "top" | "bottom" }) {
  const { phase, answer, trouble } = state;
  const input = useRef<HTMLInputElement>(null);
  const [question, setQuestion] = useState("");
  const [aloud, setAloud] = useState(readsAloud);

  const ask = (text: string) => {
    setQuestion(text);
    void actions.ask(text);
  };
  const voice = useVoice(ask, setQuestion);
  const busy = phase === "asking";
  const ready = phase === "ready";

  useEffect(() => {
    if (ready) input.current?.select();
  }, [ready]);
  useEffect(() => {
    if (aloud && answer) speak(answer.text);
    return hush;
  }, [aloud, answer]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (voice.listening) return;
    voice.forgetTrouble();
    ask(question);
  };
  const onTalk = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    voice.start();
  };
  const onTalkKey = (event: KeyboardEvent) => {
    if (!TALK_KEYS.has(event.key)) return;
    event.preventDefault();
    if (event.type === "keyup") voice.stop();
    else if (!event.repeat) voice.start();
  };
  const clear = () => {
    actions.clear();
    input.current?.select();
  };
  const toggleAloud = () => {
    keepReadingAloud(!aloud);
    setAloud(!aloud);
  };

  const dropped = answer && answerNote(answer);
  return (
    <section className="pac-pill" data-dock={dock} aria-label="Point & Chat" aria-busy={busy}>
      <form onSubmit={onSubmit}>
        <Icon name="pointer" size={18} />
        <input
          ref={input}
          autoFocus
          aria-label="Question about your screen"
          placeholder={voice.listening ? "Listening" : "Ask about your screen"}
          maxLength={LONGEST_QUESTION}
          value={question}
          readOnly={busy || voice.listening}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button
          type="button"
          className={cx("pac-button", voice.listening && "is-listening")}
          aria-label="Hold to talk"
          title="Hold to talk"
          aria-pressed={voice.listening}
          disabled={!ready}
          onPointerDown={onTalk}
          onPointerUp={voice.stop}
          onPointerCancel={voice.stop}
          onKeyDown={onTalkKey}
          onKeyUp={onTalkKey}
          onBlur={voice.stop}
        >
          <Icon name="mic" size={18} />
        </button>
        {canSpeak() && (
          <button type="button" className="pac-button" aria-label="Read answers aloud" title="Read answers aloud" aria-pressed={aloud} onClick={toggleAloud}>
            <Icon name="speaker" size={18} />
          </button>
        )}
        <button className="pac-button pac-send" aria-label="Ask" title="Ask" disabled={!ready || !question.trim() || voice.listening}>
          <Icon name="arrowUp" size={18} />
        </button>
        <button type="button" className="pac-button" aria-label="Dismiss" title="Dismiss (Esc)" onClick={() => void actions.dismiss()}>
          <Icon name="close" size={18} />
        </button>
      </form>
      <div className="pac-reply" aria-live="polite">
        {busy && <p className="pac-status shimmer">Looking at your screen</p>}
        {voice.unavailable && !busy && <p className="pac-status">{NO_VOICE}</p>}
        {trouble && <p className="pac-trouble">{trouble}</p>}
        {answer && <p className="pac-answer">{answer.text}</p>}
        {dropped && <p className="pac-status">{dropped}</p>}
      </div>
      {(answer || trouble) && (
        <footer>
          {phase !== "uncaptured" && <button type="button" onClick={clear}>Clear</button>}
          <button type="button" onClick={() => void actions.captureAgain()}>Capture again</button>
        </footer>
      )}
    </section>
  );
}

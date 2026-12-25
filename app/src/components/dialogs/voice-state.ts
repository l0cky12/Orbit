import { useCallback, useEffect, useState } from "react";
import type { SpeechEngine } from "../../core/voice/config";
import { shell, troubleOf, type VoiceStatus } from "../../native/bridge";

const TYPING_PAUSE_MS = 250;

type Answer<T> = { readonly value: T } | { readonly trouble: string };

/** Reads again when the window gets the focus back. Null until the first answer. */
export function useAnswer<T>(ask: () => Promise<T>) {
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const [round, setRound] = useState(0);
  const askAgain = useCallback(() => setRound((last) => last + 1), []);
  useEffect(() => {
    let current = true;
    const settle = (next: Answer<T>) => current && setAnswer(next);
    ask().then((value) => settle({ value }), (error: unknown) => settle({ trouble: troubleOf(error) }));
    return () => {
      current = false;
    };
  }, [ask, round]);
  useEffect(() => {
    window.addEventListener("focus", askAgain);
    return () => window.removeEventListener("focus", askAgain);
  }, [askAgain]);
  return { value: answer && "value" in answer ? answer.value : null, trouble: answer && "trouble" in answer ? answer.trouble : null, askAgain };
}

/** The status with the engine it belongs to, because an answer can arrive after another choice. */
export function useVoiceStatus(engine: SpeechEngine) {
  const key = JSON.stringify(engine);
  const ask = useCallback(async () => {
    const status: VoiceStatus = await shell.voiceStatus(JSON.parse(key) as SpeechEngine);
    return { key, status };
  }, [key]);
  const [settled, setSettled] = useState(() => ask);
  useEffect(() => {
    const wait = setTimeout(() => setSettled(() => ask), TYPING_PAUSE_MS);
    return () => clearTimeout(wait);
  }, [ask]);
  const { value, trouble, askAgain } = useAnswer(settled);
  const isChecking = settled !== ask || (!trouble && value?.key !== key);
  return { status: value?.status ?? null, trouble: isChecking ? null : trouble, isChecking, askAgain };
}

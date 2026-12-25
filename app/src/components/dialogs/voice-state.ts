import { useCallback, useEffect, useState } from "react";
import { firstVoice, type LocalEngine, type VoiceConfig } from "../../core/voice/config";
import type { Hardware } from "../../core/voice/recommend";
import { shell, troubleOf, type VoiceStatus } from "../../native/bridge";
import { view } from "../../ui/session";
import { setPref } from "./setting-rows";

const TYPING_PAUSE_MS = 250;

export const changeVoice = (next: Partial<VoiceConfig>) => setPref("voice", { ...(view.get().prefs.voice ?? firstVoice), ...next });

interface Answer {
  readonly model: string;
  readonly engine: string;
  readonly status: VoiceStatus | null;
  readonly trouble: string | null;
}

/** The last steps of the same model stay while it is checked again, so the field being typed in does not move. */
export function useVoiceStatus(model: string, engine: LocalEngine) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [installed, setInstalled] = useState<readonly string[]>([]);
  const [round, setRound] = useState(0);
  const checkAgain = useCallback(() => setRound((last) => last + 1), []);
  const key = JSON.stringify(engine);
  useEffect(() => {
    let current = true;
    const wait = setTimeout(async () => {
      try {
        const status = await shell.voiceStatus(JSON.parse(key) as LocalEngine);
        if (!current) return;
        setAnswer({ model, engine: key, status, trouble: null });
        setInstalled(status.installed);
      } catch (error) {
        if (current) setAnswer({ model, engine: key, status: null, trouble: troubleOf(error) });
      }
    }, TYPING_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [model, key, round]);
  useEffect(() => {
    window.addEventListener("focus", checkAgain);
    return () => window.removeEventListener("focus", checkAgain);
  }, [checkAgain]);
  const last = answer?.model === model ? answer : null;
  const isChecking = last?.engine !== key;
  return { status: last?.status ?? null, trouble: isChecking ? null : last.trouble, isChecking, installed, checkAgain };
}

export type Computer = { readonly hardware: Hardware } | { readonly trouble: string };

export function useHardware() {
  const [computer, setComputer] = useState<Computer | null>(null);
  useEffect(() => {
    let current = true;
    const settle = (next: Computer) => current && setComputer(next);
    shell.detectHardware().then((hardware) => settle({ hardware }), (error: unknown) => settle({ trouble: troubleOf(error) }));
    return () => {
      current = false;
    };
  }, []);
  return computer;
}

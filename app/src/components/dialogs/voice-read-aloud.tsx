import { useEffect } from "react";
import { brandOf } from "../../core/providers/catalog";
import type { Overview } from "../../core/providers/types";
import { firstSpeech, type SpeechProvider } from "../../core/voice/read-aloud";
import { isNative } from "../../native/bridge";
import { providers, useProviders } from "../../ui/models";
import { useView } from "../../ui/session";
import { stopReading } from "../chat/reading";
import { PickRow, Section, setPref, type Choice } from "./setting-rows";

const HERE: readonly Choice<SpeechProvider>[] = [
  { value: "off", label: "Off" },
  { value: "system", label: "This computer" },
];
const HOSTED: readonly Choice<SpeechProvider>[] = [
  { value: "xai", label: "xAI" },
  { value: "gemini", label: "Gemini" },
];
const CHOICES = isNative ? [...HERE, ...HOSTED] : HERE;

function noteOf(speech: SpeechProvider, overview: Overview | null): string {
  if (speech === "off") return "Replies have no Play button.";
  if (speech === "system") return "Uses the voice of this computer. No key, no cloud. Play is beside Copy on each reply.";
  const name = brandOf(speech)?.name ?? speech;
  const hasKey = overview?.api?.find(({ provider }) => provider === speech)?.key?.configured;
  const key = hasKey === false ? `Add your ${name} key in Providers first.` : `Uses your ${name} key.`;
  return `${key} Play sends the text of that reply to ${name}, which reads it with an AI voice at normal speed.`;
}

function pick(speech: SpeechProvider) {
  stopReading();
  setPref("speech", speech);
}

export function ReadAloudSettings() {
  const speech = useView((v) => v.prefs.speech ?? firstSpeech);
  const { overview } = useProviders();
  useEffect(() => void providers.load(), []);
  return (
    <Section title="Read aloud">
      <PickRow label="Speech provider" name="speech" note={noteOf(speech, overview)} choices={CHOICES} value={speech} onPick={pick} />
    </Section>
  );
}

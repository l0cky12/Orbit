import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { firstVoice } from "../../core/voice/config";
import { isNative } from "../../native/bridge";
import { build } from "../../ui/build";
import { useView } from "../../ui/session";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { Fact, Row, Section, setPref } from "./setting-rows";
import { CleanupSettings } from "./voice-cleanup";
import { Dictionaries } from "./voice-dictionary";
import { Microphones } from "./voice-microphones";
import { Models } from "./voice-models";
import { ReadAloudSettings } from "./voice-read-aloud";
import "../details/voices.css";

const TABS = [["models", "Models"], ["microphone", "Microphone"], ["read-aloud", "Read aloud"]] as const;
type Tab = (typeof TABS)[number][0];

const NeedsDesktop = ({ note }: { note: string }) => (
  <Section>
    <Fact label="Needs the desktop app" value="Not ready" note={note} />
  </Section>
);

function OfflineCalls() {
  const offline = useView((v) => v.prefs.offlineCalls ?? false);
  const ready = useView((v) => v.prefs.readyCalls ?? false);
  return (
    <Section title="Calls">
      <Row label="Offline calls only"
        note="Uses downloaded recognition, a downloaded voice and an installed Ollama model on this computer. All tools are off during offline calls. Dictation and Read aloud use their own settings.">
        <Switch large label="Offline calls only" on={offline} onToggle={() => setPref("offlineCalls", !offline)} />
      </Row>
      <Row label="Keep calls ready"
        note="Calls connect as soon as you start them. Turns on with your first call. Uses up to 900 MB of memory with local speech models. The microphone is open between calls and does not record.">
        <Switch large label="Keep calls ready" on={ready} onToggle={() => setPref("readyCalls", !ready)} />
      </Row>
      <Row label="Call privacy" note={offline
        ? "What you say stays out of the chat. Your local model writes a report, and the words are then deleted. If it still works when you hang up, its answer comes in the chat. If you switch to a hosted bot later, it can receive the report."
        : "Calls use the speech model above. What you say stays out of the chat. The bot writes a report, and the words are then deleted. If it still works when you hang up, its answer comes in the chat. Approve tools in the chat."}>{null}</Row>
    </Section>
  );
}

const Advanced = () => (
  <details className="voice-advanced">
    <summary>
      <Icon name="chevronRight" size={14} />
      <span><b>Advanced</b><small>Dictionaries, transcript cleanup{isNative && " and offline calls"}</small></span>
    </summary>
    <div>
      <Dictionaries />
      <CleanupSettings />
      {isNative && <OfflineCalls />}
    </div>
  </details>
);

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };

export function Voice({ find }: { find?: string | undefined }) {
  const voice = useView((v) => v.prefs.voice ?? firstVoice);
  const calling = useView((v) => isNative && v.voiceChat !== null);
  const [tab, setTab] = useState<Tab>(() => TABS.find(([id]) => id === find)?.[0] ?? "models");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (find) list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [find]);
  const move = (event: KeyboardEvent) => {
    const step = STEPS[event.key];
    if (!step) return;
    const next = TABS[(TABS.findIndex(([id]) => id === tab) + step + TABS.length) % TABS.length]![0];
    setTab(next);
    list.current?.querySelector<HTMLElement>(`#voice-tab-${next}`)?.focus();
    event.preventDefault();
  };
  const panels: Readonly<Record<Tab, () => ReactNode>> = {
    models: () => (build.localVoice ? <Models voice={voice} /> : <NeedsDesktop note="A browser page cannot record for these models. Dictate stays simulated here." />),
    microphone: () => (build.localVoice ? <Microphones saved={voice.microphones} /> : <NeedsDesktop note="The browser chooses the microphone." />),
    "read-aloud": () => <ReadAloudSettings />,
  };
  return (
    <div className="voice-settings">
      <div className="voice-tabs" role="tablist" aria-label="Voice" ref={list} onKeyDown={move}>
        {TABS.map(([id, label]) => (
          <button
            key={id} role="tab" id={`voice-tab-${id}`} data-voice-tab={id} aria-selected={id === tab} aria-controls="voice-tab-panel"
            tabIndex={id === tab ? 0 : -1} onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {calling && <p className="fine">Changes to speech recognition, microphone priority and offline mode apply to your next call.</p>}
      <div role="tabpanel" id="voice-tab-panel" aria-labelledby={`voice-tab-${tab}`}>{panels[tab]()}</div>
      <Advanced />
    </div>
  );
}

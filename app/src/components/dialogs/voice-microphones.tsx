import { useEffect, useRef, useState } from "react";
import { moveMicrophone, rankMicrophones, type Microphone, type RankedMicrophone } from "../../core/voice/microphones";
import { shell } from "../../native/bridge";
import { TEST_SECONDS, testMicrophone, type MicrophoneTest, type TestStep } from "../../native/microphone-test";
import { useView } from "../../ui/session";
import { changeVoice } from "../../ui/voice";
import { Icon } from "../Icon";
import { Row, Section } from "./setting-rows";
import { useAnswer } from "./voice-state";

const STATE_NAMES: Readonly<Record<RankedMicrophone["state"], string>> = { "in-use": "In use", connected: "", missing: "Not connected" };
const NONE: readonly Microphone[] = [];

const noteOf = (step: TestStep | null) => {
  switch (step?.step) {
    case "opening": return "Opening the microphone";
    case "recording": return `Say something. ${TEST_SECONDS - step.seconds} seconds left.`;
    case "loading": return "Preparing the sound";
    case "playing": return "This is how you sound";
    default: return `Records ${TEST_SECONDS} seconds and plays them back. The sound stays on this computer and is not kept.`;
  }
};

function TestRow({ microphones }: { microphones: readonly string[] }) {
  const calling = useView((v) => v.voiceChat !== null);
  const [step, setStep] = useState<TestStep | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const test = useRef<MicrophoneTest>(null);
  useEffect(() => () => test.current?.cancel(), []);
  const start = () => {
    setTrouble(null);
    test.current = testMicrophone(microphones, { onStep: setStep, onTrouble: setTrouble });
  };
  return (
    <>
      <Row label="Test microphone" note={calling ? "End the call before testing the microphone" : noteOf(step)}>
        {step?.step === "recording" && (
          <div className="meter" role="progressbar" aria-label="Recording" aria-valuemin={0} aria-valuemax={TEST_SECONDS} aria-valuenow={step.seconds}>
            <i style={{ width: `${((step.seconds + 1) / TEST_SECONDS) * 100}%` }} />
          </div>
        )}
        <button
          className="pill is-quiet" data-action="test-microphone" disabled={calling || step?.step === "opening" || step?.step === "loading"}
          onClick={() => (step ? test.current?.next() : start())}
        >
          {step ? "Stop" : "Test"}
        </button>
      </Row>
      {trouble && <p className="voice-trouble" role="alert">{trouble}</p>}
    </>
  );
}

export function Microphones({ saved }: { saved: readonly Microphone[] }) {
  const { value, trouble, askAgain } = useAnswer(shell.listMicrophones);
  const ranked = rankMicrophones(saved, value ?? NONE);
  const move = (from: number, by: 1 | -1) => changeVoice({ microphones: moveMicrophone(ranked, from, by) });
  return (
    <Section title="Microphones">
      <Row label="Priority" note={trouble ? "The system chooses the microphone for now" : "Dictate records with the first one that is connected, or with the next one if it does not open"}>
        <button className="round" data-action="refresh-microphones" aria-label="Look for microphones again" title="Look for microphones again" onClick={askAgain}>
          <Icon name="refresh" size={16} />
        </button>
      </Row>
      {value && ranked.map(({ id, name, state }, index) => (
        <Row key={id} label={`${index + 1}. ${name}`}>
          <span className="fact" data-microphone={id}>{STATE_NAMES[state]}</span>
          <button className="round" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => move(index, -1)}>
            <Icon name="chevronUp" size={16} />
          </button>
          <button className="round" aria-label={`Move ${name} down`} disabled={index === ranked.length - 1} onClick={() => move(index, 1)}>
            <Icon name="chevronDown" size={16} />
          </button>
        </Row>
      ))}
      {value && !ranked.length && <Row label="No microphone was found" note="Connect one, then look again">{null}</Row>}
      {trouble && <p className="voice-trouble" role="alert">{trouble}</p>}
      <TestRow microphones={saved.map(({ id }) => id)} />
    </Section>
  );
}

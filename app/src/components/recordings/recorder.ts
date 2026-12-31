import { speechEngine, type SpeechEngine } from "../../core/voice/config";
import { shell, troubleOf } from "../../native/bridge";
import { isMainWindow } from "../../native/documents";
import { toast } from "../../ui/overlay-state";
import { voiceOf } from "../../ui/voice";
import { hasRecordings } from "./client";
import { overview } from "./state";

const AFTER_TROUBLE_MS = 5_000;
/** agentd holds an empty answer for about 25 seconds. One that comes at once must not make this loop spin. */
const HELD_MS = 1_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A recording never goes to a speech service, also when dictation uses one. Null when this computer has no speech model. */
async function localEngine(): Promise<SpeechEngine | null> {
  const voice = { ...voiceOf(), engine: "local" as const };
  if (voice.model) return speechEngine(voice);
  const { installed: [model] } = await shell.voiceStatus(speechEngine(voice));
  return model ? speechEngine({ ...voice, model }) : null;
}

async function recordNext() {
  const asked = Date.now();
  const { start } = await shell.claimRecording();
  if (!start) {
    if (Date.now() - asked < HELD_MS) await pause(HELD_MS);
    return;
  }
  const engine = await localEngine().catch(() => null);
  try {
    await shell.beginRecording({ ...start, engine, microphones: voiceOf().microphones.map(({ id }) => id) });
  } catch (error) {
    toast(`The call is not being recorded. ${troubleOf(error)}`);
    throw error;
  } finally {
    void overview.refresh();
  }
}

let running = false;

/** The open claim also tells agentd that this computer can record, so it is asked again at once. */
export async function runRecorder() {
  if (running || !hasRecordings || !isMainWindow) return;
  running = true;
  for (;;) await recordNext().catch(() => pause(AFTER_TROUBLE_MS));
}

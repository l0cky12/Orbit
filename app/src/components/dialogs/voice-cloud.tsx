import type { CloudProvider } from "../../core/voice/config";
import { CLOUD_NAMES } from "../../core/voice/config";
import { shell, type SpeechProvider } from "../../native/bridge";
import { afterRemoving, lookAgainAt } from "../../ui/bot-voices";
import { providers } from "../../ui/models";
import { KeyForm } from "./provider-keys";

/** OpenAI and xAI use the same key for their chat models, and three of these also for voices. */
export function CloudKey({ provider, onChange }: { provider: SpeechProvider & { id: CloudProvider }; onChange: () => void }) {
  const { id, key } = provider;
  const name = CLOUD_NAMES[id];
  const change = async (request: Promise<unknown>) => {
    await request;
    onChange();
    void providers.load();
  };
  if (!key) return null;
  return (
    <KeyForm
      brand={{ id, name }} status={key} problem={null} hint={`Dictate can use ${name} once a key is saved.`}
      onSave={(value) => change(shell.saveSpeechKey(id, value).then(() => { if (id !== "openai") void lookAgainAt(id); }))}
      onDelete={() => change(shell.deleteSpeechKey(id).then(() => { if (id !== "openai") void afterRemoving(id); }))}
    />
  );
}

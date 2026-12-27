import { CLOUD_NAMES, type CloudProvider } from "../../core/voice/config";
import { shell, type SpeechProvider } from "../../native/bridge";
import { providers } from "../../ui/models";
import { KeyForm } from "./provider-keys";
import { Fact, Row, Section } from "./setting-rows";
import { useAnswer } from "./voice-state";

export function CloudKey({ provider, onChange }: { provider: CloudProvider; onChange: () => void }) {
  const { value, trouble, askAgain } = useAnswer(shell.speechProviders);
  const name = CLOUD_NAMES[provider];
  const found = value?.find(({ id }) => id === provider);
  const change = async (request: Promise<SpeechProvider>) => {
    await request;
    askAgain();
    onChange();
    // OpenAI and xAI use the same key for their chat models.
    void providers.load();
  };
  return (
    <Section title={name}>
      <Row
        label="Recordings leave this computer"
        note={`${name} receives audio for dictation and calls. Choose Local for anything that you may not share with them.`}
      >
        {null}
      </Row>
      {found && <Fact label="Model" value={found.model} />}
      {found?.key && (
        <KeyForm
          brand={{ id: provider, name }} status={found.key} problem={null} hint={`Dictate uses ${name} once a key is saved.`}
          onSave={(key) => change(shell.saveSpeechKey(provider, key))} onDelete={() => change(shell.deleteSpeechKey(provider))}
        />
      )}
      {trouble && <p className="voice-trouble" role="alert">{trouble}</p>}
    </Section>
  );
}

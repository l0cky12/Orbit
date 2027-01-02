import { useCallback, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { z } from 'zod';
import { problemText } from '../../api/client';
import { IS_ANDROID, PHONE } from '../../lib/phone';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button, IconButton } from '../../ui/Button';
import { Fact } from '../../ui/Fact';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';
import { space } from '../../ui/theme';
import { canCall } from '../../voice/CallControls';
import { speech } from '../../voice/speech';

const Services = z.object({ providers: z.array(z.object({ id: z.string(), name: z.string(), model: z.string(), key: z.object({ configured: z.boolean() }).nullable() })) });
const Dictionary = z.object({ words: z.array(z.string()) });

function Words() {
  const client = useClient();
  const load = useCallback(() => client.request('/v1/dictionary', Dictionary), [client]);
  const { data, error, reload } = useResource(load);
  const [word, setWord] = useState('');
  const [isBusy, setBusy] = useState(false);
  const save = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await reload();
      haptics.good();
      return true;
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not save it', problemText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const words = [word.trim()];
    if (words[0] && (await save(() => client.request('/v1/dictionary', Dictionary, { method: 'POST', body: { words } })))) setWord('');
  };
  const remove = (old: string) =>
    Alert.alert(`Remove "${old}"?`, 'This changes the dictionary on all your devices.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void save(() => client.request(`/v1/dictionary/${encodeURIComponent(old)}`, z.unknown(), { method: 'DELETE' })) },
    ]);
  return (
    <Card style={styles.card}>
      <Label variant="heading">Dictionary</Label>
      <Label variant="small" color="textSoft">Names and words that Skydocked should spell your way in dictation on your computer.</Label>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data?.words.length === 0 && <Label color="textSoft">No words yet</Label>}
      {data?.words.map((each) => (
        <View key={each} style={styles.line}>
          <Label style={styles.name}>{each}</Label>
          <IconButton icon="trash" label={`Remove ${each}`} disabled={isBusy} onPress={() => remove(each)} />
        </View>
      ))}
      {data && (
        <>
          <Field label="New word" value={word} onChangeText={setWord} autoCorrect={false} maxLength={100} editable={!isBusy} onSubmitEditing={() => void add()} />
          <Button label="Add word" icon="plus" kind="soft" disabled={!word.trim()} isBusy={isBusy} onPress={() => void add()} />
        </>
      )}
    </Card>
  );
}

export default function VoiceSettings() {
  const client = useClient();
  const load = useCallback(async () => (await client.request('/v1/speech-providers', Services)).providers, [client]);
  const resource = useResource(load);
  const { data, error, reload } = resource;
  return (
    <Screen title="Voice" resource={resource} lead={<BackButton fallback="/settings" />}>
      <Card style={styles.card}>
        <Label variant="heading">On this {PHONE}</Label>
        <Fact name="Dictation" value={speech ? 'Ready' : 'Not available'} />
        <Fact name="Voice calls" value={canCall ? 'Ready' : IS_ANDROID ? 'Needs Android 13 or later' : 'Not available'} />
        <Label variant="small" color="textSoft">Dictation uses the speech recognition of this {PHONE}. Tap the microphone in a chat to start.</Label>
      </Card>
      <Card style={styles.card}>
        <Label variant="heading">Speech services</Label>
        {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
        {!data && !error && <Label color="textSoft">Checking…</Label>}
        {data?.map(({ id, name, model, key }) => (
          <View key={id} style={styles.line}>
            <View style={styles.name}>
              <Label variant="strong">{name}</Label>
              <Label variant="small" color="textSoft">{model}</Label>
            </View>
            {key?.configured ? <Chip text="Key saved" tone="good" /> : <Chip text="No key" />}
          </View>
        ))}
        <Label variant="small" color="textSoft">Your computer uses these for speech. Add a key in the Skydocked desktop app, under Settings, Voice.</Label>
      </Card>
      <Words />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  name: { flex: 1 },
});

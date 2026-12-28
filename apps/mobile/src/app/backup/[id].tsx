import { useLocalSearchParams } from 'expo-router';
import { Alert } from 'react-native';
import { CopyTranscript } from '../../backup/CopyTranscript';
import { useCopies } from '../../backup/device';
import { useResource } from '../../state/use-resource';
import { BackButton, useLeave } from '../../ui/BackButton';
import { IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Notice, Screen } from '../../ui/Screen';

const MAX_TITLE = 100;

const dayOf = (date: string) => new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' });

export default function ImportedCopyScreen() {
  const copies = useCopies();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error } = useResource(copies.list);
  const copy = data?.copies.find((entry) => entry.id === id);
  const name = copy?.bot.name.slice(0, MAX_TITLE);
  const leave = useLeave('/backup');

  const remove = async () => {
    try {
      await copies.remove(id);
      haptics.good();
      leave();
    } catch {
      haptics.bad();
      Alert.alert('Could not remove it', 'The copy could not be removed from this phone. Try again.');
    }
  };
  const confirmRemove = () =>
    Alert.alert(`Remove the copy of ${name}?`, 'Only this imported copy is removed. Your chats and the file it came from do not change.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => void remove() },
    ]);

  return (
    <Screen
      title={name ?? 'Imported copy'}
      lead={<BackButton fallback="/backup" />}
      action={copy && <IconButton icon="trash" label="Remove copy" onPress={confirmRemove} />}
    >
      {copy && (
        <>
          <Card>
            <Label variant="strong">Read-only copy</Label>
            <Label color="textSoft">{`Exported ${dayOf(copy.exportedAt)} and imported ${dayOf(copy.importedAt)}. It is only on this phone. You cannot reply in it, and Skydocked does not see it.`}</Label>
          </Card>
          <CopyTranscript bot={copy.bot} items={copy.items} />
        </>
      )}
      {(error || (data && !copy)) && <Notice icon="questionmark.folder" title="This copy cannot be opened" text="It is no longer on this phone, or it could not be read." />}
    </Screen>
  );
}

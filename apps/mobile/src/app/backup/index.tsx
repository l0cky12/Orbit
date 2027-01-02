import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, StyleSheet } from 'react-native';
import { problemText } from '../../api/client';
import { readConversations } from '../../backup/conversations';
import { CopyError } from '../../backup/copies';
import { chooseImport, useCopies, type ChosenFile } from '../../backup/device';
import { backupFile } from '../../backup/export';
import type { ImportedConversation, ImportedCopy } from '../../backup/import';
import { countMessages, previewImport, type ImportState } from '../../backup/preview';
import { relativeTime } from '../../lib/when';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Capped } from '../../ui/Capped';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip, Row } from '../../ui/Row';
import { Screen } from '../../ui/Screen';
import { space } from '../../ui/theme';
import { useShare } from '../../ui/use-share';

/** agentd lists only this many chats, the latest ones. */
const LISTED = 50;
const ROWS = 100;
const STATES: Record<ImportState, string> = { new: 'New', imported: 'Already imported', repeated: 'Twice in this file', empty: 'No messages' };

const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? '' : 's'}`;

function BackupCard() {
  const router = useRouter();
  const client = useClient();
  const { data: sessions, error } = useResource(client.sessions);
  const { isSharing, share } = useShare();
  const [progress, setProgress] = useState('');
  const hasNone = sessions?.length === 0;

  const backUp = () =>
    share(async () => {
      setProgress('Reading your chats');
      const latest = await client.sessions();
      const conversations = await readConversations(client, latest, (read) => setProgress(`Read ${read} of ${count(latest.length, 'chat')}`));
      const { name, text } = backupFile(conversations);
      return { name, content: text };
    });

  return (
    <Card style={styles.card}>
      <Label variant="heading">Back up</Label>
      <Label color="textSoft">
        {hasNone ? 'There are no chats to back up yet.' : `${sessions ? count(sessions.length, 'chat') : 'Your chats'} in one JSON file, which Skydocked can import on a phone or a computer.`}
      </Label>
      {sessions && sessions.length >= LISTED && <Label color="textSoft">{`Skydocked lists only the ${LISTED} latest chats, so older ones are not in the backup.`}</Label>}
      {error ? (
        <Label variant="small" color="danger">
          {problemText(error)}
        </Label>
      ) : null}
      {isSharing && progress && (
        <Label variant="small" color="textSoft">
          {progress}
        </Label>
      )}
      <Button label="Back up all chats" icon="square.and.arrow.up" isBusy={isSharing} disabled={hasNone} onPress={() => void backUp()} />
      <Button label="Export one chat as a web page" icon="doc.richtext" kind="soft" disabled={hasNone || isSharing} onPress={() => router.push('/backup/export')} />
    </Card>
  );
}

type ImportCardProps = { saved: readonly ImportedCopy[]; onImported: () => Promise<void> };

function ImportCard({ saved, onImported }: ImportCardProps) {
  const copies = useCopies();
  const [chosen, setChosen] = useState<ChosenFile | null>(null);
  const [isBusy, setBusy] = useState(false);
  const found = chosen?.result.ok ? chosen.result.conversations : undefined;
  const entries = useMemo(() => found && previewImport(found, saved), [found, saved]);
  const added = entries?.filter(({ state }) => state === 'new').map(({ conversation }) => conversation) ?? [];

  const choose = async () => {
    setBusy(true);
    try {
      const file = await chooseImport();
      if (file) setChosen(file);
    } catch {
      haptics.bad();
      Alert.alert('Could not open the file', 'Choose it again.');
    } finally {
      setBusy(false);
    }
  };
  const save = async (conversations: ImportedConversation[]) => {
    setBusy(true);
    try {
      await copies.add(conversations);
      haptics.good();
      setChosen(null);
      await onImported();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not import', failure instanceof CopyError ? failure.message : 'The copies could not be saved on this phone.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={styles.card}>
      <Label variant="heading">Import</Label>
      <Label color="textSoft">Choose a backup or one conversation that Skydocked exported as JSON, up to 50 MB. It is kept as a read-only copy on this phone and is never sent to your computer.</Label>
      {chosen && !chosen.result.ok && (
        <Label color="danger" selectable>
          {`${chosen.name}: ${chosen.result.reason}`}
        </Label>
      )}
      {chosen && entries ? (
        <>
          <Label variant="strong">{`${chosen.name} has ${count(entries.length, 'conversation')}. ${added.length ? `${added.length} will be added.` : 'There is nothing new to add.'}`}</Label>
          <Capped items={entries} step={ROWS}>
            {(shown) =>
              shown.map(({ conversation, messages, state }, index) => (
                <Row key={index} title={conversation.bot.name} detail={count(messages, 'message')} end={<Chip text={STATES[state]} tone={state === 'new' ? 'good' : 'quiet'} />} />
              ))
            }
          </Capped>
          <Button
            label={added.length ? `Import ${count(added.length, 'conversation')}` : 'Nothing to import'}
            icon="square.and.arrow.down"
            isBusy={isBusy}
            disabled={added.length === 0}
            onPress={() => void save(added)}
          />
          <Button label="Cancel" kind="soft" feel="tap" disabled={isBusy} onPress={() => setChosen(null)} />
        </>
      ) : (
        <Button label="Choose file" icon="folder" kind="soft" isBusy={isBusy} onPress={() => void choose()} />
      )}
    </Card>
  );
}

export default function BackupScreen() {
  const copies = useCopies();
  const router = useRouter();
  const { data, error, reload } = useResource(copies.list);
  const saved = data?.copies ?? [];

  return (
    <Screen title="Backup and import" lead={<BackButton fallback="/settings/general" />}>
      <BackupCard />
      {data && <ImportCard saved={data.copies} onImported={reload} />}
      {error ? <Label color="danger">The imported copies on this phone could not be read.</Label> : null}
      {data && (saved.length > 0 || data.unreadable > 0) && (
        <Card>
          <Label variant="heading">Imported copies</Label>
          {data.unreadable > 0 && <Label color="textSoft">{`${count(data.unreadable, 'saved copy file')} could not be read. This version of the app may be too old for them.`}</Label>}
          <Capped items={saved} step={ROWS}>
            {(shown) =>
              shown.map(({ id, bot, items, importedAt }) => (
                <Row
                  key={id}
                  icon="lock.doc"
                  title={bot.name}
                  detail={`${count(countMessages(items), 'message')} · imported ${relativeTime(Date.parse(importedAt))}`}
                  onPress={() => router.push({ pathname: '/backup/[id]', params: { id } })}
                />
              ))
            }
          </Capped>
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
});

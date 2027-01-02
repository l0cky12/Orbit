import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { isUnsupported, problemText } from '../../api/client';
import type { Memory } from '../../api/schema';
import { relativeTime } from '../../lib/when';
import { CATEGORY_NAMES, categoriesIn, categoryOf, editNotice, shownMemories, type Category, type Edited } from '../../memory/edit';
import { CategoryPicker, MemoryEditor } from '../../memory/MemoryEditor';
import { readersOf, sourceOf } from '../../memory/source';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button, IconButton } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';
import { space } from '../../ui/theme';

function AddMemory({ onAdded }: { onAdded: () => void }) {
  const router = useRouter();
  const client = useClient();
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'ask-in-chat' | { problem: string }>('idle');

  const add = async () => {
    setState('busy');
    try {
      await client.addMemory(text.trim());
      haptics.good();
      setText(current => current === text ? '' : current);
      setState('idle');
      onAdded();
    } catch (error) {
      haptics.bad();
      setState(isUnsupported(error) ? 'ask-in-chat' : { problem: problemText(error) });
    }
  };
  const askInChat = () => {
    router.push({ pathname: '/chat/[id]', params: { id: 'new', draft: `Remember this: ${text.trim()}` } });
    setText('');
    setState('idle');
  };

  return (
    <Card style={styles.add}>
      <Field label="New memory" placeholder="I prefer short answers." value={text} onChangeText={setText} multiline maxLength={2_000} />
      {state === 'ask-in-chat' ? (
        <>
          <Label variant="small" color="textSoft">
            The Skydocked version on your computer cannot save a memory straight from the app. Skydocked can still save it from a chat, and asks for your approval first.
          </Label>
          <Button label="Ask in a chat" icon="bubble.left" onPress={askInChat} />
        </>
      ) : (
        <Button label="Remember" icon="plus" kind="soft" disabled={!text.trim()} isBusy={state === 'busy'} onPress={() => void add()} />
      )}
      {typeof state === 'object' && (
        <Label variant="small" color="danger">
          {state.problem}
        </Label>
      )}
    </Card>
  );
}

export default function MemoryTab() {
  const client = useClient();
  const resource = useResource(client.memories);
  const { data, error, reload } = resource;
  const router = useRouter();
  const { data: sources = [], reload: reloadSources } = useResource(client.memorySources);
  const { data: bots = [] } = useResource(client.agents);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Category | null>(null);
  const [editing, setEditing] = useState<Memory | null>(null);
  const present = data ? categoriesIn(data) : [];
  const category = picked && present.includes(picked) ? picked : null;
  const shown = data && shownMemories(data, { query, category });

  const remove = async (id: number) => {
    try {
      await client.removeMemory(id);
      haptics.good();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not forget it', problemText(failure));
    }
    await Promise.all([reload(), reloadSources()]);
  };
  const confirmRemove = ({ id, text }: Memory) =>
    Alert.alert('Forget this?', text, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Forget', style: 'destructive', onPress: () => void remove(id) },
    ]);
  const saved = (before: Memory, edited: Edited) => {
    setEditing((open) => (open === before ? null : open));
    if (edited.kind === 'old-kept') haptics.bad();
    else haptics.good();
    const notice = editNotice(edited, data ?? []);
    if (notice) Alert.alert(notice.title, notice.text);
    void reload();
    void reloadSources();
  };

  if (isUnsupported(error)) {
    return (
      <Screen title="Memory" lead={<BackButton fallback="/" />} resource={resource}>
        <Notice icon="arrow.down.circle" title="Update Skydocked to see its memory" text="The version on your computer does not have this yet. Chats still work." />
      </Screen>
    );
  }
  return (
    <Screen title="Memory" lead={<BackButton fallback="/" />} resource={resource}>
      <AddMemory onAdded={() => { void reload(); void reloadSources(); }} />
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && (data.length > 4 || query !== '') && <Field label="Search" value={query} onChangeText={setQuery} autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" />}
      {data?.length === 0 && <Notice icon="star" title="Nothing saved yet" text="Skydocked uses these facts in every new chat." />}
      {present.length > 1 && <CategoryPicker options={[{ value: null, label: 'All' }, ...present.map((value) => ({ value, label: CATEGORY_NAMES[value] }))]} value={category} onPick={setPicked} />}
      {data && data.length > 0 && shown?.length === 0 && <Label color="textSoft">No memory matches.</Label>}
      {shown?.map((memory) => {
        const kind = categoryOf(memory);
        const readers = readersOf(memory, bots ?? []);
        const source = sourceOf(memory.id, sources ?? [], bots ?? []);
        const { open } = source ?? {};
        return (
          <Card key={memory.id} style={styles.memory}>
            <View style={styles.words}>
              <Label selectable>{memory.subject ? `${memory.subject}: ${memory.text}` : memory.text}</Label>
              <View style={styles.meta}>
                {kind && <Chip text={CATEGORY_NAMES[kind]} />}
                <Label variant="small" color="textFaint">
                  {`Saved ${relativeTime(Date.parse(memory.createdAt))}`}
                </Label>
              </View>
              {readers !== '' && <Label variant="small" color="textSoft">{readers}</Label>}
              {source && (open
                ? <Label variant="small" color="accent" accessibilityRole="link" onPress={() => router.push({ pathname: open.pathname, params: { id: open.id } })}>{source.text}</Label>
                : <Label variant="small" color="textFaint">{source.text}</Label>)}
            </View>
            <IconButton icon="pencil" label="Edit this" onPress={() => setEditing(memory)} />
            <IconButton icon="trash" label="Forget this" onPress={() => confirmRemove(memory)} />
          </Card>
        );
      })}
      <MemoryEditor memory={editing} onClose={() => setEditing(null)} onSaved={saved} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  add: { gap: space.m },
  memory: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  words: { flex: 1, gap: 4 },
  meta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.s },
});

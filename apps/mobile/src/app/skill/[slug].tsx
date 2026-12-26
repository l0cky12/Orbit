import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { problemText } from '../../api/client';
import type { Skill } from '../../api/schema';
import { SkillEditor } from '../../skills/SkillEditor';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Markdown } from '../../ui/Markdown';
import { Screen, Trouble } from '../../ui/Screen';
import { space } from '../../ui/theme';

export default function SkillScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const router = useRouter();
  const navigation = useNavigation();
  const client = useClient();
  const resource = useResource(useCallback(() => client.skill(slug), [client, slug]));
  const { data, error, reload, replace } = resource;
  const [isRaw, setRaw] = useState(false);
  const [isEditing, setEditing] = useState(false);
  const [isDeleting, setDeleting] = useState(false);
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/skills'));

  const remove = async () => {
    setDeleting(true);
    try {
      await client.removeSkill(slug);
      haptics.good();
      if (navigation.isFocused()) leave();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not delete it', problemText(failure));
      setDeleting(false);
    }
  };
  const confirmRemove = ({ name, slug: folder }: Skill) =>
    Alert.alert(`Delete ${name}?`, `This deletes the folder ${folder} from your computer, with every file in it. You cannot undo this.`, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove() },
    ]);

  return (
    <Screen
      title={data?.name ?? 'Skill'}
      resource={resource}
      lead={<IconButton icon="chevron.left" label="Back" onPress={leave} />}
      action={data && !data.provider && <IconButton icon="pencil" label="Edit skill" disabled={isDeleting} onPress={() => setEditing(true)} />}
    >
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && (
        <>
          <Card style={styles.card}>
            <Label color="textSoft" selectable>
              {data.description}
            </Label>
            <Label variant="small" color="textFaint" selectable>
              {[data.provider ? `From ${data.provider}` : `skills/${data.slug}/SKILL.md`, ...data.files].join('\n')}
            </Label>
          </Card>
          <Card style={styles.card}>
            {isRaw ? (
              <Label variant="mono" selectable>
                {data.instructions}
              </Label>
            ) : (
              <Markdown text={data.instructions} />
            )}
          </Card>
          <View style={styles.actions}>
            <Button label={isRaw ? 'Show formatted' : 'Show raw text'} icon={isRaw ? 'doc.richtext' : 'chevron.left.forwardslash.chevron.right'} kind="soft" feel="tap" onPress={() => setRaw(!isRaw)} />
            {!data.provider && <Button label="Delete skill" icon="trash" kind="danger" isBusy={isDeleting} onPress={() => confirmRemove(data)} />}
          </View>
        </>
      )}
      {data && isEditing && (
        <SkillEditor
          skill={data}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            replace(saved);
          }}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  actions: { gap: space.m },
});

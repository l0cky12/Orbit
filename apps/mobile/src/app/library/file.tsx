import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Image, StyleSheet, View } from 'react-native';
import { problemText } from '../../api/client';
import type { LibraryPreview } from '../../api/schema';
import { relativeTime } from '../../lib/when';
import { nameIn, sizeText } from '../../library/rows';
import { useShare } from '../../library/share';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button, IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { LongMarkdown, LongText } from '../../ui/LongText';
import { Notice, Screen, Trouble } from '../../ui/Screen';
import { space } from '../../ui/theme';

const NOT_SUPPORTED = 'Orbit cannot show this type of file.';

function Picture({ uri, name }: { uri: string; name: string }) {
  const [shape, setShape] = useState<number | 'broken'>(1);
  if (shape === 'broken') return <Notice icon="eye.slash" title="No preview" text={NOT_SUPPORTED} />;
  return (
    <Card>
      <Image
        accessible
        accessibilityLabel={name}
        source={{ uri }}
        resizeMode="contain"
        style={{ width: '100%', aspectRatio: shape }}
        onLoad={({ nativeEvent: { source } }) => source.width > 0 && source.height > 0 && setShape(source.width / source.height)}
        onError={() => setShape('broken')}
      />
    </Card>
  );
}

function Preview({ file, preview }: LibraryPreview) {
  switch (preview.kind) {
    case 'image':
      return <Picture uri={`data:${file.type};base64,${preview.data}`} name={nameIn(file.path)} />;
    case 'none':
      return <Notice icon="eye.slash" title="No preview" text={preview.reason === 'too_large' ? 'This image is too large to show here.' : NOT_SUPPORTED} />;
    case 'text':
      if (!preview.text) return <Notice icon="doc" title="This file is empty" />;
      return (
        <>
          {preview.truncated && <Label color="textSoft">This is only the start of the file. Save it to see the rest.</Label>}
          <Card>{file.type === 'text/markdown' ? <LongMarkdown text={preview.text} /> : <LongText variant="mono" text={preview.text} />}</Card>
        </>
      );
  }
}

export default function LibraryFileScreen() {
  const { path } = useLocalSearchParams<{ path: string }>();
  const router = useRouter();
  const navigation = useNavigation();
  const client = useClient();
  const resource = useResource(useCallback(() => client.previewFile(path), [client, path]));
  const { data, error, reload } = resource;
  const { isSharing, share } = useShare();
  const [isDeleting, setDeleting] = useState(false);
  const name = nameIn(path);
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/library'));

  const remove = async () => {
    setDeleting(true);
    try {
      await client.removeFile(path);
      haptics.good();
      if (navigation.isFocused()) leave();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not delete it', problemText(failure));
      setDeleting(false);
    }
  };
  const confirmRemove = () =>
    Alert.alert('Delete this file?', `${path} will be deleted from the workspace on your computer. You cannot undo this.`, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove() },
    ]);

  return (
    <Screen title={name} resource={resource} lead={<IconButton icon="chevron.left" label="Back" onPress={leave} />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && (
        <>
          <Card>
            <Label variant="small" color="textSoft" selectable>
              {path}
            </Label>
            <Label variant="small" color="textFaint">
              {`${sizeText(data.file.size)} · changed ${relativeTime(Date.parse(data.file.modifiedAt))}`}
            </Label>
          </Card>
          <View style={styles.actions}>
            <Button label="Save or share" icon="square.and.arrow.up" isBusy={isSharing} disabled={isDeleting} onPress={() => void share(() => ({ name, content: client.fileContent(path) }))} />
            <Button label="Delete file" icon="trash" kind="danger" isBusy={isDeleting} disabled={isSharing} onPress={confirmRemove} />
          </View>
          <Preview {...data} />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { gap: space.m },
});

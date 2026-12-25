import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { isUnsupported } from '../../api/client';
import { relativeTime } from '../../lib/when';
import { findFiles, groupRows, type FileKind } from '../../library/rows';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { IconButton } from '../../ui/Button';
import { Capped } from '../../ui/Capped';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import type { IconName } from '../../ui/Icon';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';

const ROWS = 200;
const ICONS: Record<FileKind, IconName> = { image: 'photo', video: 'film', audio: 'waveform', page: 'doc.text', file: 'doc' };

export default function LibraryScreen() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.library);
  const { data, error, reload } = resource;
  const [query, setQuery] = useState('');
  const rows = useMemo(() => findFiles(data?.files ?? [], query), [data, query]);
  const lead = <IconButton icon="chevron.left" label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />;

  if (isUnsupported(error)) {
    return (
      <Screen title="Library" resource={resource} lead={lead}>
        <Notice icon="arrow.down.circle" title="Update Orbit on your computer" text="The version on your computer does not have the Library yet. Chats still work." />
      </Screen>
    );
  }
  return (
    <Screen title="Library" resource={resource} lead={lead}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && data.files.length > 0 && (
        <Field testID="library-search" label="Search" value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" />
      )}
      {data?.truncated && <Label color="textSoft">The workspace has more files than the Library can list. Some files, even new ones, are not shown.</Label>}
      {data?.files.length === 0 && <Notice icon="folder" title="Nothing here yet" text="Files that Orbit writes in the workspace will show up here." />}
      {data && data.files.length > 0 && rows.length === 0 && <Label color="textSoft">No file matches your search.</Label>}
      <Capped items={rows} step={ROWS}>
        {(shown) =>
          groupRows(shown).map(({ title, rows: group }) => (
            <Card key={title}>
              <Label variant="heading" accessibilityRole="header">
                {title}
              </Label>
              {group.map(({ path, name, folder, kind, size, modifiedAt }) => (
                <Row
                  key={path}
                  icon={ICONS[kind]}
                  title={name}
                  detail={[folder, size, relativeTime(modifiedAt)].filter(Boolean).join(' · ')}
                  onPress={() => router.push({ pathname: '/library/file', params: { path } })}
                />
              ))}
            </Card>
          ))
        }
      </Capped>
    </Screen>
  );
}

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { View } from 'react-native';
import type { DaemonClient } from '../../api/client';
import { Document } from '../../pages/PageSplit';
import { useClient } from '../../state/app';
import { addEvents, emptyTranscript } from '../../state/transcript';
import { useResource } from '../../state/use-resource';
import { IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Markdown } from '../../ui/Markdown';
import { Screen, Trouble } from '../../ui/Screen';
import { useTheme } from '../../ui/theme';

async function sourceHistory(client: DaemonClient, sessionId: string, turnId: string | undefined) {
  let transcript = emptyTranscript;
  let after = 0;
  for (;;) {
    const events = await client.events(sessionId, after);
    const last = events.at(-1);
    if (!last || last.seq <= after) return transcript;
    transcript = addEvents(transcript, turnId ? events.filter((event) => 'turnId' in event && event.turnId === turnId) : events);
    if (turnId && events.some((event) => event.kind === 'turn_ended' && event.turnId === turnId)) return transcript;
    after = last.seq;
  }
}

function History({ sessionId, turnId }: { sessionId: string; turnId?: string }) {
  const client = useClient();
  const { data, error, reload } = useResource(useCallback(() => sourceHistory(client, sessionId, turnId), [client, sessionId, turnId]));
  if (error) return <Trouble error={error} onRetry={() => void reload()} />;
  if (!data) return <Label>Opening source…</Label>;
  const messages = data.entries.filter((entry) => entry.kind === 'assistant' || entry.kind === 'user' || entry.kind === 'teammate');
  return messages.length ? <Card>{messages.map((entry) => <Markdown key={entry.id} text={entry.text} />)}</Card> : <Label>No messages in this source.</Label>;
}

function Evidence({ id, version }: { id: string; version: number }) {
  const client = useClient();
  const theme = useTheme().isDark ? 'dark' : 'light';
  const { data, error, reload } = useResource(useCallback(() => client.page(id, version, theme), [client, id, version, theme]));
  if (error) return <Trouble error={error} onRetry={() => void reload()} />;
  return data ? <>
    <Label>{`${data.title} · Version ${data.version} of ${data.latest}`}</Label>
    <View style={{ height: 480 }}><Document html={data.html} /></View>
  </> : <Label>Opening Page…</Label>;
}

export default function GoalSourceScreen() {
  const { kind, id, version, sessionId, turnId } = useLocalSearchParams<{ kind: string; id?: string; version?: string; sessionId?: string; turnId?: string }>();
  const router = useRouter();
  const title = kind === 'page' ? 'Page evidence' : 'Original conversation';
  return <Screen title={title} lead={<IconButton icon="chevron.left" label="Back" onPress={() => router.canGoBack() ? router.back() : router.replace('/goals')} />}>
    {kind === 'page' && id && version ? <Evidence id={id} version={Number(version)} />
      : kind === 'session' && sessionId ? <History sessionId={sessionId} turnId={turnId} />
      : <Label>This source is unavailable.</Label>}
  </Screen>;
}

import { Redirect, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator } from 'react-native';
import { DaemonError, type DaemonClient } from '../../../api/client';
import { notificationsApi } from '../../../notifications/api';
import { pathOf } from '../../../notifications/links';
import { findChat } from '../../../notifications/target';
import { connection } from '../../../state/app';
import { useResource } from '../../../state/use-resource';
import { useStore } from '../../../state/use-store';
import { BackButton } from '../../../ui/BackButton';
import { Notice, Screen, Trouble } from '../../../ui/Screen';

export default function OpenLink() {
  const { kind, id } = useLocalSearchParams<{ kind: string; id: string }>();
  const { current } = useStore(connection.store);
  if (current.status !== 'connected' || (kind !== 'bot' && kind !== 'card')) return <Redirect href="/" />;
  return <Target key={`${kind}/${id}`} client={current.client} kind={kind} id={id} />;
}

function Target({ client, kind, id }: { client: DaemonClient; kind: 'bot' | 'card'; id: string }) {
  const find = useCallback(() => findChat(notificationsApi(client), kind, id), [client, kind, id]);
  const { data, error, reload } = useResource(find);
  if (data) return <Redirect href={pathOf({ kind: 'chat', id: data }) as Href} />;
  const isGone = error instanceof DaemonError && error.problem === 'rejected' && error.status === 404;
  return (
    <Screen title="Open in Skydocked" lead={<BackButton fallback="/" />}>
      {isGone ? (
        <Notice icon="questionmark.circle" title="Not found" text="This link points to a Bot or a card that is not on your computer." />
      ) : error ? (
        <Trouble error={error} onRetry={() => void reload()} />
      ) : (
        <ActivityIndicator />
      )}
    </Screen>
  );
}

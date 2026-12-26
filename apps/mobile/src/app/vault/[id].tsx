import { Stack, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator } from 'react-native';
import { useState } from 'react';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Notice, Screen, Trouble } from '../../ui/Screen';
import type { Category, Listing } from '../../vault/api';
import { CATEGORIES } from '../../vault/entries';
import { EntryEditor } from '../../vault/EntryEditor';
import { useVault } from '../../vault/use-vault';

/** Loads once. The form must not change under the person who fills it in. */
function useOpenedWith(latest: Listing | undefined) {
  const [first, setFirst] = useState(latest);
  if (!first && latest) setFirst(latest);
  return first;
}

export default function EntryScreen() {
  const { id, category: wanted, preset } = useLocalSearchParams<{ id: string; category?: string; preset?: string }>();
  const vault = useVault();
  const { data, error, reload } = useResource(vault.list);
  const listing = useOpenedWith(data);
  const isNew = id === 'new';
  const entry = listing?.entries.find((one) => one.id === id) ?? null;
  const category: Category = entry?.category ?? CATEGORIES.find(({ value }) => value === wanted)?.value ?? 'api_key';

  if (listing && (isNew || entry)) return <EntryEditor entry={entry} category={category} preset={listing.presets.find((one) => one.id === preset) ?? null} />;
  return (
    <Screen title="Vault" lead={<BackButton fallback="/vault" />}>
      <Stack.Screen options={{ gestureEnabled: true }} />
      {listing ? <Notice icon="questionmark.circle" title="It is gone" text="This entry is no longer in the Vault." /> : error ? <Trouble error={error} onRetry={() => void reload()} /> : <ActivityIndicator />}
    </Screen>
  );
}

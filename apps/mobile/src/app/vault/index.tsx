import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet } from 'react-native';
import { isUnsupported } from '../../api/client';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button, IconButton } from '../../ui/Button';
import { Capped } from '../../ui/Capped';
import { Choices } from '../../ui/Choices';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';
import { space } from '../../ui/theme';
import type { Category, Entry } from '../../vault/api';
import { CATEGORIES, findEntries } from '../../vault/entries';
import { EntryCard } from '../../vault/EntryCard';
import { VaultLocked } from '../../vault/home';
import { UnlockCard } from '../../vault/UnlockCard';
import { useHomeVault, useVault } from '../../vault/use-vault';

const REFRESH_MS = 20_000;
const CARDS = 40;
const SEARCH_FROM = 8;
const OTHER = 'other';

export default function VaultScreen() {
  const router = useRouter();
  const vault = useVault();
  const home = useHomeVault();
  const resource = useResource(vault.list, REFRESH_MS);
  const { data, error, reload } = resource;
  const [category, setCategory] = useState<Category>('api_key');
  const [query, setQuery] = useState('');
  const { add, empty } = CATEGORIES.find(({ value }) => value === category) ?? CATEGORIES[0]!;
  const presets = data?.presets ?? [];
  const providers = useMemo(() => new Map(presets.map(({ id, label }) => [id, label])), [presets]);
  const entries = (data?.entries ?? []).filter((entry) => entry.category === category);
  const found = entries.length >= SEARCH_FROM ? findEntries(entries, query) : entries;
  const lead = <BackButton fallback="/settings" />;

  const create = (preset?: string) => router.push({ pathname: '/vault/[id]', params: { id: 'new', category, ...(preset && { preset }) } });
  const edit = ({ id }: Entry) => router.push({ pathname: '/vault/[id]', params: { id, category } });

  /** A service with a saved key opens that key, because its name is taken. */
  const pickPreset = (id: string) => {
    const saved = entries.find(({ title }) => title === presets.find((preset) => preset.id === id)?.keyName);
    if (saved) edit(saved);
    else create(id === OTHER ? undefined : id);
  };

  if (isUnsupported(error)) {
    return (
      <Screen title="Vault" resource={resource} lead={lead}>
        <Notice icon="arrow.down.circle" title="Update Skydocked on your computer" text="The version on your computer does not have the Vault yet. Chats still work." />
      </Screen>
    );
  }
  if (home && error instanceof VaultLocked) {
    return (
      <Screen title="Vault" lead={lead}>
        <UnlockCard isNew={error.isNew} unlock={home.unlock} onUnlocked={() => void reload()} />
      </Screen>
    );
  }
  return (
    <Screen title="Vault" resource={resource} lead={lead} action={data && <IconButton icon="plus" label={add} onPress={() => create()} />}>
      <Label color="textSoft">{home ? 'Only you can open this Vault, with your passphrase. Your Bots cannot use what you save here.' : 'Your Bots can use what you save here right away. They never see the secret itself.'}</Label>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && (
        <>
          <Choices
            options={CATEGORIES}
            chosen={[category]}
            onPick={(value) => {
              setCategory(value);
              setQuery('');
            }}
          />
          {category === 'api_key' && (
            <Card style={styles.card}>
              <Label variant="strong">Add a key for</Label>
              <Choices options={[...presets.map(({ id, label }) => ({ value: id, label })), { value: OTHER, label: 'Something else' }]} chosen={[]} onPick={pickPreset} />
            </Card>
          )}
          {entries.length >= SEARCH_FROM && <Field testID="vault-search" label="Search" value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" />}
          {entries.length === 0 && (
            <Notice icon="lock.shield" title="Nothing here yet" text={home ? 'What you save stays encrypted in your Home.' : empty}>
              {category !== 'api_key' && <Button label={add} icon="plus" onPress={() => create()} />}
            </Notice>
          )}
          {entries.length > 0 && found.length === 0 && <Label color="textSoft">Nothing matches your search.</Label>}
          <Capped items={found} step={CARDS}>
            {(shown) => shown.map((entry) => <EntryCard key={entry.id} entry={entry} providers={providers} onEdit={() => edit(entry)} onRemoved={() => void reload()} />)}
          </Capped>
          <Card>
            <Row icon="square.and.arrow.down" title="Import" detail="From a .env file, 1Password, Bitwarden or Chrome" onPress={() => router.push('/vault/import')} />
            <Row icon="externaldrive" title="Backup and restore" detail="Move your Vault to another computer" onPress={() => router.push('/vault/backup')} />
          </Card>
          {home && <Button label="Lock the Vault" icon="lock.shield" kind="soft" onPress={() => void home.lock().catch(() => {}).then(reload)} />}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
});

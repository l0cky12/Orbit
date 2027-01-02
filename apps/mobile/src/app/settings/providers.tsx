import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { providerGroups, selectionText, type ProviderGroup } from '../../lib/models';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Fact } from '../../ui/Fact';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Chip } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';
import { space } from '../../ui/theme';

const FEW = 4;

function Provider({ group: { name, models, problem }, accounts }: { group: ProviderGroup; accounts: readonly string[] }) {
  const [isOpen, setOpen] = useState(false);
  const shown = isOpen ? models : models.slice(0, FEW);
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Label variant="heading" style={styles.name}>{name}</Label>
        {problem ? <Chip text="Needs attention" tone="warn" /> : <Chip text="Connected" tone="good" />}
      </View>
      {problem && <Label variant="small" color="warn">{problem}</Label>}
      {accounts.length > 0 && <Fact name={accounts.length === 1 ? 'Account' : 'Accounts'} value={accounts.join(', ')} />}
      {models.length > 0 && (
        <View style={styles.models}>
          <Label variant="small" color="textSoft">{models.length === 1 ? '1 model' : `${models.length} models`}</Label>
          {shown.map(({ id, name: model }) => <Label key={id}>{model}</Label>)}
        </View>
      )}
      {models.length > FEW && <Button label={isOpen ? 'Show fewer' : `Show all ${models.length}`} kind="soft" feel="tap" onPress={() => setOpen(!isOpen)} />}
    </Card>
  );
}

export default function ProviderSettings() {
  const client = useClient();
  const resource = useResource(client.overview);
  const { data, error, reload } = resource;
  const groups = data ? providerGroups(data) : [];
  // The computer can name a default that has no connected account. No chat can use that one.
  const standard = groups.find(({ provider }) => provider === data?.configured.provider);
  const accountsOf = (provider: string) => (data?.accounts ?? []).filter((account) => account.provider === provider && !account.isNew).map(({ label }) => label).filter(Boolean);
  return (
    <Screen title="Providers" resource={resource} lead={<BackButton fallback="/settings" />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {!data && !error && <Label color="textSoft">Checking your providers…</Label>}
      {data && groups.length > 0 && (
        <Card style={styles.card}>
          {standard && <Fact name="Default provider" value={standard.name} />}
          {standard && data.configured.model && <Fact name="Default model" value={selectionText(data.configured, groups)} />}
          <Label variant="small" color="textSoft">To use another model in a chat, tap the model name under the message box.</Label>
        </Card>
      )}
      {data && groups.length === 0 && <Notice icon="globe" title="No providers yet" text="Connect one in the Skydocked desktop app, under Settings, Providers." />}
      {groups.map((group) => <Provider key={group.provider} group={group} accounts={accountsOf(group.provider)} />)}
      {groups.length > 0 && <Label variant="small" color="textSoft">Add or remove accounts in the Skydocked desktop app. The changes show here.</Label>}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  name: { flex: 1 },
  models: { gap: space.xs },
});

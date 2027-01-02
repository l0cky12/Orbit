import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, StyleSheet, Switch, View } from 'react-native';
import { problemText } from '../../api/client';
import { IS_ANDROID, PHONE } from '../../lib/phone';
import { usePermissions } from '../../settings/use-permissions';
import { connection, useClient } from '../../state/app';
import { CleanupError } from '../../state/connection';
import { useResource } from '../../state/use-resource';
import { useStore } from '../../state/use-store';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Fact } from '../../ui/Fact';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip } from '../../ui/Row';
import { Screen } from '../../ui/Screen';
import { space, useTheme } from '../../ui/theme';

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Signing out deletes what the phone keeps for the account, so it says how much that is. */
function keptText(unsent: number, drafts: number): string {
  const parts = [unsent && `${counted(unsent, 'message', 'messages')} not sent`, drafts && counted(drafts, 'draft', 'drafts')].filter(Boolean);
  return parts.length ? ` This also deletes ${parts.join(' and ')} on this ${PHONE}.` : '';
}

/** Where the browsers and commands of a Cloud box reach the internet. Nothing shows for a Home that has no such choice. */
function Network() {
  const theme = useTheme();
  const { resource: { data }, isBusy, change } = usePermissions();
  if (!data?.settings.cloud) return null;
  const { settings, canEdit } = data;
  return (
    <Card style={styles.card}>
      <Label variant="heading">Network</Label>
      <View style={styles.line}>
        <View style={styles.words}>
          <Label variant="strong">Route through your computer</Label>
          <Label variant="small" color="textSoft">When connected, cloud browsers and commands use the network of your computer.</Label>
        </View>
        <Switch
          accessibilityLabel="Route through your computer"
          disabled={isBusy || !canEdit}
          value={settings.routeThroughComputer ?? false}
          onValueChange={(routeThroughComputer) => void change(() => ({ routeThroughComputer }))}
          trackColor={{ true: theme.accentFill }}
          thumbColor={IS_ANDROID ? '#FFFFFF' : undefined}
        />
      </View>
      <Fact name="Active route" value={settings.routeActive ? 'Through your computer' : 'Direct cloud internet'} />
    </Card>
  );
}

export default function AccountSettings() {
  const router = useRouter();
  const client = useClient();
  const check = useCallback(async () => {
    const start = Date.now();
    await client.health();
    return Date.now() - start;
  }, [client]);
  const { data: tookMs, error, reload } = useResource(check);
  const unsent = Object.keys(useStore(connection.unsent.store).byChat).length;
  const drafts = Object.keys(useStore(connection.drafts.store).byChat).length;
  const [isTesting, setTesting] = useState(false);
  const [isLeaving, setLeaving] = useState(false);

  const test = async () => {
    setTesting(true);
    await reload();
    setTesting(false);
  };
  const leave = client.account ? 'Sign out' : 'Disconnect';
  const forget = async () => {
    setLeaving(true);
    try {
      const revoked = await connection.forget();
      if (!revoked) Alert.alert(`Signed out on this ${PHONE}`, 'Skydocked Cloud did not confirm that it ended this session. It may stay valid until it expires.');
    } catch (failure) {
      setLeaving(false);
      if (failure instanceof CleanupError) return Alert.alert('Signed out with cleanup pending', failure.message);
      Alert.alert('Could not remove the token', 'Unlock the phone and try again.');
    }
  };
  const confirmForget = () => {
    haptics.attention();
    const message = client.account
      ? `This removes the session on this ${PHONE}. Your chats stay on Skydocked Cloud.${keptText(unsent, drafts)}`
      : `The app deletes the address and the token. Your chats stay on the computer.${keptText(unsent, drafts)}`;
    Alert.alert(`${leave} this ${PHONE}?`, message, [
      { text: 'Cancel', style: 'cancel' },
      { text: leave, style: 'destructive', onPress: () => void forget() },
    ]);
  };

  return (
    <Screen title="Account" lead={<BackButton fallback="/settings" />}>
      <Card style={styles.card}>
        <View style={styles.line}>
          <Label variant="heading">{client.account ? 'Skydocked Home' : 'Connection'}</Label>
          {error ? <Chip text="Not connected" tone="danger" /> : tookMs !== undefined ? <Chip text="Connected" tone="good" /> : <Chip text="Checking" />}
        </View>
        {client.account ? <Fact name="Account" value={client.account.email} /> : <Fact name="Token" value={IS_ANDROID ? 'Saved on this phone, encrypted' : 'Saved in the keychain'} />}
        <Fact name="Address" value={client.url.replace(/^https?:\/\//, '')} />
        {tookMs !== undefined && !error && <Fact name="Answered in" value={`${tookMs} ms`} />}
        {error ? <Label variant="small" color="danger">{problemText(error)}</Label> : null}
        <Button label="Test connection" icon="antenna.radiowaves.left.and.right" kind="soft" isBusy={isTesting} onPress={() => void test()} />
        {!client.account && <Button label="Change address or token" disabled={isLeaving} icon="arrow.left.arrow.right" kind="soft" onPress={() => router.push('/connection')} />}
        <Button label={leave} isBusy={isLeaving} kind="danger" feel="tap" onPress={confirmForget} />
      </Card>
      <Card style={styles.card}>
        <Label variant="heading">On this {PHONE}</Label>
        <Fact name="Message drafts" value={drafts ? String(drafts) : 'None'} />
        <Fact name="Messages not sent" value={unsent ? String(unsent) : 'None'} />
        <Label variant="small" color="textSoft">A message you start writing stays on this {PHONE} until you send it.</Label>
      </Card>
      <Network />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.l },
  words: { flex: 1, gap: 2 },
});

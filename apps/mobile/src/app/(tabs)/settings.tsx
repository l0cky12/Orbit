import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Linking, StyleSheet, View } from 'react-native';
import { problemText } from '../../api/client';
import { connection, rememberChoice, useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Chip, Row } from '../../ui/Row';
import { Screen } from '../../ui/Screen';
import { space } from '../../ui/theme';

const SOURCE = 'https://github.com/l0cky12/grok-bot-clone';

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <View style={styles.fact} accessible accessibilityLabel={`${name}, ${value}`}>
      <Label color="textSoft">{name}</Label>
      <Label style={styles.value} selectable>
        {value}
      </Label>
    </View>
  );
}

export default function Settings() {
  const router = useRouter();
  const client = useClient();
  const check = useCallback(async () => {
    const start = Date.now();
    const { version } = await client.health();
    return { tookMs: Date.now() - start, version };
  }, [client]);
  const { data, error, reload } = useResource(check);
  const [isTesting, setTesting] = useState(false);

  const test = async () => {
    setTesting(true);
    await reload();
    setTesting(false);
  };
  const forget = async () => {
    rememberChoice(null);
    await connection.forget().catch(() => Alert.alert('Could not remove the token', 'Unlock the phone and try again.'));
  };
  const confirmForget = () => {
    haptics.attention();
    Alert.alert('Disconnect this iPhone?', 'The app deletes the address and the token. Your chats stay on the computer.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: () => void forget() },
    ]);
  };

  return (
    <Screen title="Settings">
      <Card style={styles.card}>
        <View style={styles.fact}>
          <Label variant="heading">Connection</Label>
          {error ? <Chip text="Not connected" tone="danger" /> : data ? <Chip text="Connected" tone="good" /> : <Chip text="Checking" />}
        </View>
        <Fact name="Address" value={client.url.replace(/^http:\/\//, '')} />
        <Fact name="Token" value="Saved in the keychain" />
        {data && !error && <Fact name="Answered in" value={`${data.tookMs} ms`} />}
        {error ? (
          <Label variant="small" color="danger">
            {problemText(error)}
          </Label>
        ) : null}
        <Button label="Test connection" icon="antenna.radiowaves.left.and.right" kind="soft" isBusy={isTesting} onPress={() => void test()} />
        <Button label="Change address or token" icon="arrow.left.arrow.right" kind="soft" onPress={() => router.push('/connection')} />
        <Button label="Disconnect" kind="danger" feel="tap" onPress={confirmForget} />
      </Card>
      <Card>
        <Row icon="lock.shield" title="Vault" detail="Keys, logins, addresses and cards your Bots can use" onPress={() => router.push('/vault')} />
        <Row icon="folder" title="Library" detail="The files in the workspace on your computer" onPress={() => router.push('/library')} />
        <Row icon="bell" title="Notifications" detail="Replies, routines and approvals, and Siri" onPress={() => router.push('/notifications')} />
        <Row icon="externaldrive" title="Backup and import" detail="Save your chats, or open saved ones" onPress={() => router.push('/backup')} />
      </Card>
      <Card style={styles.card}>
        <Label variant="heading">About</Label>
        <Fact name="App version" value={Constants.expoConfig?.version ?? 'Unknown'} />
        <Fact name="Expo SDK" value={Constants.expoConfig?.sdkVersion ?? 'Unknown'} />
        <Fact name="Orbit on your computer" value={data ? (data.version ?? 'Version not reported') : 'Unknown'} />
        <Button label="Source code" icon="arrow.up.right" kind="soft" feel="tap" onPress={() => void Linking.openURL(SOURCE).catch(() => {})} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  fact: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.l },
  value: { flexShrink: 1, textAlign: 'right' },
});

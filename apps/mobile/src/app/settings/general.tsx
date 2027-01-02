import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { Linking, StyleSheet } from 'react-native';
import { useClient } from '../../state/app';
import { look, pickScheme, type Scheme } from '../../state/keep';
import { useResource } from '../../state/use-resource';
import { useStore } from '../../state/use-store';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Choices, type Choice } from '../../ui/Choices';
import { Fact } from '../../ui/Fact';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Screen } from '../../ui/Screen';
import { space } from '../../ui/theme';

const SOURCE = 'https://github.com/l0cky12/Skydocked';
const SCHEMES: readonly Choice<Scheme>[] = [
  { value: 'auto', label: 'Follow system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function GeneralSettings() {
  const router = useRouter();
  const client = useClient();
  const { scheme } = useStore(look);
  const { data } = useResource(client.health);
  return (
    <Screen title="General" lead={<BackButton fallback="/settings" />}>
      <Card style={styles.card}>
        <Label variant="heading">Theme</Label>
        <Choices options={SCHEMES} chosen={[scheme]} onPick={pickScheme} />
      </Card>
      <Card>
        <Row icon="bell" title="Notifications" detail="Replies, routines and approvals" onPress={() => router.push('/notifications')} />
        <Row icon="clock" title="Routines" detail="Work that your bots do on a schedule" onPress={() => router.push('/routines')} />
        <Row icon="star" title="Memory" detail="What your bots remember" onPress={() => router.push('/memory')} />
        <Row icon="book" title="Skills" detail="Instructions that your bots can follow" onPress={() => router.push('/skills')} />
        <Row icon="folder" title="Library" detail="Files in your workspace" onPress={() => router.push('/library')} />
        <Row icon="externaldrive" title="Backup and import" detail="Save your chats, or open saved ones" onPress={() => router.push('/backup')} />
      </Card>
      <Card style={styles.card}>
        <Label variant="heading">About</Label>
        <Fact name="App version" value={Constants.expoConfig?.version ?? 'Unknown'} />
        {data?.version && <Fact name={client.account ? 'Skydocked Home' : 'Skydocked on your computer'} value={data.version} />}
        <Button label="Source code" icon="arrow.up.right" kind="soft" feel="tap" onPress={() => void Linking.openURL(SOURCE).catch(() => {})} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({ card: { gap: space.m } });

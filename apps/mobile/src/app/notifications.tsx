import { setStringAsync } from 'expo-clipboard';
import { getRandomBytes } from 'expo-crypto';
import { Redirect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, Switch, View } from 'react-native';
import { problemText, type DaemonClient } from '../api/client';
import { localZone } from '../lib/when';
import type { RegisteredDevice } from '../notifications/alerts';
import { notificationsApi, type Bot, type Channel, type NotificationSettings } from '../notifications/api';
import { alerts } from '../notifications/phone';
import { DEFAULT_SERVER, isTime, newWebhook, topicOf } from '../notifications/settings';
import { connection } from '../state/app';
import { useResource } from '../state/use-resource';
import { useStore } from '../state/use-store';
import { BackButton } from '../ui/BackButton';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { Notice, Screen, Trouble } from '../ui/Screen';
import { space, useTheme } from '../ui/theme';
import { IS_ANDROID, PHONE } from '../lib/phone';

const ROUTES: Record<Channel, string> = {
  apns: 'Your computer sends them through Apple, so they arrive at once.',
  webhook: 'Your computer sends them through the ntfy app, so they arrive at once.',
  local: `This app asks your computer for them. In the background ${IS_ANDROID ? 'Android' : 'iOS'} decides when, so they can be hours late. Set up ntfy below to get them at once.`,
};

type Change = (change: Partial<NotificationSettings>) => void;

export default function NotificationsScreen() {
  const { current } = useStore(connection.store);
  if (current.status !== 'connected') return <Redirect href="/" />;
  return <Settings key={current.client.url} client={current.client} token={current.token} />;
}

function Settings({ client, token }: { client: DaemonClient; token: string }) {
  const { url, account } = client;
  const load = useCallback(async () => {
    const { bots } = notificationsApi(client);
    const [device, all] = await Promise.all([alerts.refresh({ url, token, account }), bots()]);
    return { device, bots: all };
  }, [client, url, token, account]);
  const { data, error, replace, reload } = useResource(load);
  const [isBusy, setBusy] = useState(false);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (failure) {
      haptics.bad();
      Alert.alert('That did not work', problemText(failure));
    } finally {
      setBusy(false);
    }
  };
  const show = (device: RegisteredDevice | null) => data && replace({ ...data, device });
  const turnOn = () =>
    run(async () => {
      const device = await alerts.turnOn({ url, token, account });
      if (device) show(device);
      else
        Alert.alert(`${IS_ANDROID ? 'Android' : 'iOS'} blocks notifications from Skydocked`, `Allow them in the ${PHONE} settings, then turn them on here.`, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open settings', onPress: () => void Linking.openSettings() },
        ]);
    });
  const turnOff = () =>
    run(async () => {
      await alerts.turnOff();
      show(null);
    });
  const change: Change = (next) => void run(async () => show(await alerts.change(next)));
  const test = () =>
    run(async () => {
      if ((await alerts.test()) === 'local') await alerts.collect();
    });

  return (
    <Screen title="Notifications" lead={<BackButton fallback="/settings/general" />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : !data && <ActivityIndicator />}
      {data && !data.device && (
        <Notice icon="bell" title="Know when Skydocked needs you" text="Get a notification when a Bot replies, a routine finishes, or a card needs your approval.">
          <Button label="Turn on notifications" isBusy={isBusy} onPress={() => void turnOn()} />
        </Notice>
      )}
      {data?.device && (
        <>
          <Card style={styles.card}>
            {data.device.backgroundUnavailable ? (
              <>
                <Label variant="heading">Background checks unavailable</Label>
                <Label color="warn" accessibilityRole="alert">{data.device.channel === 'local' ? 'Skydocked can only check for notifications while the app is open.' : 'Push notifications are on, but Skydocked cannot check for missed messages in the background.'}</Label>
                <Button label="Retry background setup" kind="soft" disabled={isBusy} onPress={() => void run(reload)} />
              </>
            ) : (
              <>
                <Label variant="heading">Notifications are on</Label>
                <Label color="textSoft">{ROUTES[data.device.channel]}</Label>
              </>
            )}
            <Toggle
              label="Show what the message says"
              detail="Off, a notification says only that something happened. On, the text can show on the locked screen and passes through the service that delivers it."
              value={data.device.showPreview}
              disabled={isBusy}
              onChange={(showPreview) => change({ showPreview })}
            />
            <Button label="Send a test" icon="bell.badge" kind="soft" isBusy={isBusy} onPress={() => void test()} />
            <Button label="Turn off" kind="danger" feel="tap" disabled={isBusy} onPress={() => void turnOff()} />
          </Card>
          <Ntfy webhook={data.device.webhook} isBusy={isBusy} onChange={change} />
          <Quiet key={JSON.stringify(data.device.quietHours)} hours={data.device.quietHours} isBusy={isBusy} onChange={change} />
          <Mutes bots={data.bots} muted={data.device.mutedBots} isBusy={isBusy} onChange={change} />
        </>
      )}
      <Shortcuts />
    </Screen>
  );
}

function Toggle({ label, detail, value, disabled, onChange }: { label: string; detail?: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  const { accentFill } = useTheme();
  return (
    <View style={styles.toggle}>
      <View style={styles.words}>
        <Label>{label}</Label>
        {detail && (
          <Label variant="small" color="textSoft">
            {detail}
          </Label>
        )}
      </View>
      <Switch accessibilityLabel={label} trackColor={{ true: accentFill }} value={value} disabled={disabled} onValueChange={onChange} />
    </View>
  );
}

function Ntfy({ webhook, isBusy, onChange }: { webhook: string | null; isBusy: boolean; onChange: Change }) {
  const [server, setServer] = useState(DEFAULT_SERVER);
  const [isCopied, setCopied] = useState(false);
  const next = newWebhook(server, getRandomBytes);

  if (webhook === null)
    return (
      <Card style={styles.card}>
        <Label variant="heading">ntfy</Label>
        <Label color="textSoft">ntfy is a free app from the App Store. It gives a sideloaded Skydocked notifications that arrive at once.</Label>
        <Field label="Server" value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
        <Button label="Set up ntfy" kind="soft" isBusy={isBusy} disabled={next === null} onPress={() => next && onChange({ webhook: next })} />
      </Card>
    );
  return (
    <Card style={styles.card}>
      <Label variant="heading">ntfy</Label>
      <Label color="textSoft">Install ntfy from the App Store, tap +, and subscribe to this topic. Anyone who knows the topic can read your notifications.</Label>
      <Label selectable>{topicOf(webhook)}</Label>
      <Button
        label={isCopied ? 'Copied' : 'Copy topic'}
        icon="doc.on.doc"
        kind="soft"
        onPress={() => void setStringAsync(topicOf(webhook)).then(() => setCopied(true))}
      />
      <Button label="Stop using ntfy" kind="danger" feel="tap" disabled={isBusy} onPress={() => onChange({ webhook: null })} />
    </Card>
  );
}

function Quiet({ hours, isBusy, onChange }: { hours: NotificationSettings['quietHours']; isBusy: boolean; onChange: Change }) {
  const [start, setStart] = useState(hours?.start ?? '22:00');
  const [end, setEnd] = useState(hours?.end ?? '07:00');
  const isValid = isTime(start) && isTime(end) && start !== end;
  const isSaved = hours?.start === start && hours.end === end;
  const field = { editable: !isBusy, keyboardType: 'numbers-and-punctuation', maxLength: 5 } as const;
  return (
    <Card style={styles.card}>
      <Label variant="heading">Quiet hours</Label>
      <Label color="textSoft">{hours ? `Nothing arrives from ${hours.start} to ${hours.end}. You find it in the app later.` : 'Choose when nothing may arrive. Write times such as 22:00.'}</Label>
      <Field label="From" value={start} onChangeText={setStart} {...field} />
      <Field label="To" value={end} onChangeText={setEnd} {...field} />
      <Button label="Save quiet hours" kind="soft" isBusy={isBusy} disabled={!isValid || isSaved} onPress={() => onChange({ quietHours: { start, end, timezone: localZone() } })} />
      {hours && <Button label="Turn off quiet hours" kind="danger" feel="tap" disabled={isBusy} onPress={() => onChange({ quietHours: null })} />}
    </Card>
  );
}

function Mutes({ bots, muted, isBusy, onChange }: { bots: readonly Bot[]; muted: readonly string[]; isBusy: boolean; onChange: Change }) {
  const listed = [...bots, ...muted.filter((id) => !bots.some((bot) => bot.id === id)).map((id) => ({ id, name: 'An older chat' }))];
  if (listed.length === 0) return null;
  return (
    <Card style={styles.card}>
      <Label variant="heading">Bots</Label>
      <Label color="textSoft">Turn off the ones that may not notify you.</Label>
      {listed.map(({ id, name }) => (
        <Toggle
          key={id}
          label={name || 'Untitled chat'}
          value={!muted.includes(id)}
          disabled={isBusy}
          onChange={(isHeard) => onChange({ mutedBots: isHeard ? muted.filter((other) => other !== id) : [...muted, id] })}
        />
      ))}
    </Card>
  );
}

function Shortcuts() {
  return (
    <Card style={styles.card}>
      <Label variant="heading">Siri and the share sheet</Label>
      <Label color="textSoft">Say “Ask Skydocked”, or use Ask Skydocked and Send to Bot in the Shortcuts app.</Label>
      <Label color="textSoft">
        To share from any app, make a shortcut with Send to Bot. Turn on Show in Share Sheet, and choose Shortcut Input as the message for links and text, or as the image for pictures.
      </Label>
      <Button label="Open Shortcuts" icon="arrow.up.right" kind="soft" feel="tap" onPress={() => void Linking.openURL('shortcuts://').catch(() => {})} />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  words: { flex: 1, gap: 2 },
});

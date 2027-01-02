import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { ConnectForm } from '../connect/ConnectForm';
import { HomeForm, suppliedCloudAddress } from '../connect/HomeForm';
import { connection } from '../state/app';
import { useStore } from '../state/use-store';
import { Choices } from '../ui/Choices';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Screen } from '../ui/Screen';
import { space } from '../ui/theme';
import { IS_ANDROID, PHONE } from '../lib/phone';

const STEPS = [
  `Turn on Tailscale on this ${PHONE} and on the computer that runs Skydocked.`,
  'On the computer, start the Skydocked relay. It prints the address to type here.',
  'Copy the token from the file ~/.agentd/token on the computer.',
];

const MODES = [{ value: 'relay', label: 'Relay' }, { value: 'home', label: 'Skydocked Cloud' }] as const;

export default function Connect() {
  const [mode, setMode] = useState<'relay' | 'home'>(suppliedCloudAddress || IS_ANDROID ? 'home' : 'relay');
  const [busy, setBusy] = useState(false);
  const { ended } = useStore(connection.store);
  return (
    <Screen title="Connect to Skydocked">
      <View style={styles.hero}>
        <Image source={require('../../assets/splash.png')} style={styles.face} accessibilityIgnoresInvertColors />
        <Label color="textSoft" style={styles.intro}>
          {mode === 'home'
            ? 'Sign in to your Skydocked Cloud account. Your chats, Bots, memory and routines continue here, even when your computer is off.'
            : 'Connect to Skydocked on your computer over your private Tailscale network.'}
        </Label>
      </View>
      {ended && mode === 'home' && (
        <Label color="warn" accessibilityRole="alert">
          Your Skydocked Cloud session ended. Sign in again to carry on. Messages and drafts you did not send are still on this {PHONE} for this account.
        </Label>
      )}
      <Choices options={MODES} chosen={[mode]} onPick={setMode} disabled={busy} />
      {mode === 'home' ? <HomeForm busy={busy} setBusy={setBusy} /> : <Relay />}
    </Screen>
  );
}

function Relay() {
  return (
    <>
      <ConnectForm submit="Connect" />
      <Card>
        <Label variant="strong">Before you connect</Label>
        {STEPS.map((step, index) => (
          <View key={step} style={styles.step}>
            <Label variant="small" color="accent" style={styles.number}>
              {index + 1}
            </Label>
            <Label variant="small" color="textSoft" style={styles.intro}>
              {step}
            </Label>
          </View>
        ))}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  hero: { flexDirection: 'row', alignItems: 'center', gap: space.l, paddingBottom: space.s },
  face: { width: 64, height: 64 },
  intro: { flex: 1 },
  step: { flexDirection: 'row', gap: space.m },
  number: { width: 12, fontWeight: '700' },
});

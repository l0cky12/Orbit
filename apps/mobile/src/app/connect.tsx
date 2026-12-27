import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { ConnectForm } from '../connect/ConnectForm';
import { HomeForm } from '../connect/HomeForm';
import { Choices } from '../ui/Choices';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Screen } from '../ui/Screen';
import { space } from '../ui/theme';

const STEPS = [
  'Turn on Tailscale on this iPhone and on the computer that runs Orbit.',
  'On the computer, start the Orbit relay. It prints the address to type here.',
  'Copy the token from the file ~/.agentd/token on the computer.',
];

const MODES = [{ value: 'relay', label: 'Relay' }, { value: 'home', label: 'Orbit Home' }] as const;

export default function Connect() {
  const [mode, setMode] = useState<'relay' | 'home'>('relay');
  const [busy, setBusy] = useState(false);
  return (
    <Screen title="Connect to Orbit">
      <View style={styles.hero}>
        <Image source={require('../../assets/splash.png')} style={styles.face} accessibilityIgnoresInvertColors />
        <Label color="textSoft" style={styles.intro}>
          {mode === 'home'
            ? 'Use the same Orbit Home address and account as on your computer.'
            : 'Connect to Orbit on your computer over your private Tailscale network.'}
        </Label>
      </View>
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

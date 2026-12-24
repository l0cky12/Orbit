import { Image, StyleSheet, View } from 'react-native';
import { ConnectForm } from '../connect/ConnectForm';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Screen } from '../ui/Screen';
import { space } from '../ui/theme';

const STEPS = [
  'Turn on Tailscale on this iPhone and on the computer that runs Orbit.',
  'On the computer, start the Orbit relay. It prints the address to type here.',
  'Copy the token from the file ~/.agentd/token on the computer.',
];

export default function Connect() {
  return (
    <Screen title="Connect to Orbit">
      <View style={styles.hero}>
        <Image source={require('../../assets/splash.png')} style={styles.face} accessibilityIgnoresInvertColors />
        <Label color="textSoft" style={styles.intro}>
          Orbit runs on your own computer. This app talks to it over your private Tailscale network.
        </Label>
      </View>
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
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { flexDirection: 'row', alignItems: 'center', gap: space.l, paddingBottom: space.s },
  face: { width: 64, height: 64 },
  intro: { flex: 1 },
  step: { flexDirection: 'row', gap: space.m },
  number: { width: 12, fontWeight: '700' },
});

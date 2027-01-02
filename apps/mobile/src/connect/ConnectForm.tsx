import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';
import { connection } from '../state/app';
import { CleanupError, type Checked } from '../state/connection';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Icon } from '../ui/Icon';
import { Label } from '../ui/Label';
import { space, useTheme } from '../ui/theme';
import { PHONE } from '../lib/phone';

const TYPING_MS = 600;
const DOT = '•';

type Health = { state: 'waiting' } | { state: 'checking' } | Extract<Checked, { ok: false }> | Extract<Checked, { ok: true }>;

function HealthLine({ health }: { health: Health }) {
  const theme = useTheme();
  if ('state' in health) {
    const isChecking = health.state === 'checking';
    return (
      <View style={styles.health}>
        {isChecking ? <ActivityIndicator size="small" color={theme.textSoft} /> : <Icon name="circle.dashed" size={18} color={theme.textFaint} />}
        <Label variant="small" color="textSoft" style={styles.grow}>
          {isChecking ? 'Checking the connection' : 'Fill in both fields to check the connection.'}
        </Label>
      </View>
    );
  }
  return (
    <View style={styles.health} accessibilityLiveRegion="polite">
      <Icon name={health.ok ? 'checkmark.circle.fill' : 'exclamationmark.triangle.fill'} size={18} color={health.ok ? theme.good : theme.danger} />
      <Label variant="small" color={health.ok ? 'good' : 'danger'} style={styles.grow}>
        {health.ok ? `Skydocked answered in ${health.tookMs} ms` : health.problem}
      </Label>
    </View>
  );
}

export function ConnectForm({ address: firstAddress = '', submit, onConnected }: { address?: string; submit: string; onConnected?: () => void }) {
  const [address, setAddress] = useState(firstAddress);
  const [token, setToken] = useState('');
  const [isEditingToken, setEditingToken] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [health, setHealth] = useState<Health>({ state: 'waiting' });
  const [saving, setSaving] = useState<'idle' | 'busy' | 'failed'>('idle');

  useEffect(() => {
    if (!address.trim() || !token.trim()) return setHealth({ state: 'waiting' });
    let isCurrent = true;
    setHealth({ state: 'checking' });
    const timer = setTimeout(async () => {
      const checked = await connection.check(address, token);
      if (!isCurrent) return;
      setHealth(checked);
      haptics[checked.ok ? 'good' : 'bad']();
    }, TYPING_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [address, token, attempt]);

  const isHealthy = 'ok' in health && health.ok;
  const connect = async () => {
    if (!isHealthy) return setAttempt((count) => count + 1);
    setSaving('busy');
    try {
      await connection.connect(health);
      onConnected?.();
    } catch (error) {
      if (error instanceof CleanupError) {
        setSaving('idle');
        Alert.alert(`Previous data still on this ${PHONE}`, error.message);
      } else setSaving('failed');
    }
  };

  return (
    <Card style={styles.form}>
      <Field
        label="Address"
        testID="address"
        placeholder="100.101.102.103:7718"
        value={address}
        onChangeText={setAddress}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        textContentType="URL"
        returnKeyType="next"
      />
      <Field
        label="Token"
        testID="token"
        placeholder="Paste the token from the computer"
        // Not `secureTextEntry`: iOS offers to save a secure field as a password, whatever its content type, and that prompt covers the chat list.
        value={isEditingToken ? token : DOT.repeat(token.length)}
        // A key press can arrive before the dots are replaced.
        onChangeText={(text) => text.includes(DOT) || setToken(text)}
        onFocus={() => setEditingToken(true)}
        onBlur={() => setEditingToken(false)}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        textContentType="none"
        returnKeyType="done"
      />
      <Button label="Paste token" icon="doc.on.clipboard" kind="soft" feel="tap" onPress={() => void Clipboard.getStringAsync().then((text) => text && setToken(text.trim()))} />
      <HealthLine health={health} />
      {saving === 'failed' && (
        <Label variant="small" color="danger">
          The {PHONE} could not save the token in its keychain. Unlock the phone and try again.
        </Label>
      )}
      <Button label={isHealthy || 'state' in health ? submit : 'Check again'} disabled={'state' in health} isBusy={saving === 'busy'} onPress={() => void connect()} />
    </Card>
  );
}

const styles = StyleSheet.create({
  form: { gap: space.l, padding: space.xl },
  health: { flexDirection: 'row', alignItems: 'center', gap: space.s, minHeight: 24 },
  grow: { flex: 1 },
});

import { useState } from 'react';
import { buildCloudAddress } from '../api/address';
import { BUILD_CLOUD_URL } from '../api/cloud';
import { DaemonError, problemText } from '../api/client';
import { connection } from '../state/app';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { space } from '../ui/theme';

/** The address that the build of the app supplies, if any. A person who signs in is then never asked for a server. */
export const suppliedCloudAddress = buildCloudAddress(BUILD_CLOUD_URL);

export function HomeForm({ busy, setBusy, supplied = suppliedCloudAddress }: { busy: boolean; setBusy: (value: boolean) => void; supplied?: string | null }) {
  const [typed, setTyped] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<{ text: string; isWaiting: boolean } | null>(null);
  const server = supplied ?? typed;

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await connection.signIn(server, email, password);
    } catch (error) {
      setProblem({ text: problemText(error), isWaiting: error instanceof DaemonError && error.code === 'home_starting' });
      setBusy(false);
    }
  };

  return (
    <Card style={{ gap: space.l, padding: space.xl }}>
      {supplied === null ? (
        <Field
          label="Skydocked Cloud address"
          testID="home-address"
          placeholder="https://cloud.example.com"
          keyboardType="url"
          textContentType="URL"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          value={typed}
          onChangeText={setTyped}
        />
      ) : (
        <Label variant="small" color="textSoft" testID="home-supplied">
          {`Skydocked Cloud at ${new URL(supplied).host}`}
        </Label>
      )}
      <Field
        label="Email"
        testID="home-email"
        keyboardType="email-address"
        textContentType="username"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        value={email}
        onChangeText={setEmail}
      />
      <Field
        label="Password"
        testID="home-password"
        textContentType="password"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        value={password}
        onChangeText={setPassword}
      />
      {problem && (
        <Label color={problem.isWaiting ? 'warn' : 'danger'} accessibilityRole="alert">
          {problem.text}
        </Label>
      )}
      <Button label="Sign in" isBusy={busy} disabled={!server.trim() || !email.trim() || !password} onPress={() => void submit()} />
    </Card>
  );
}

import { useState } from 'react';
import { problemText } from '../api/client';
import { connection } from '../state/app';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { space } from '../ui/theme';

export function HomeForm({ busy, setBusy }: { busy: boolean; setBusy: (value: boolean) => void }) {
  const [server, setServer] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState('');

  const submit = async () => {
    setBusy(true);
    setProblem('');
    try {
      await connection.signIn(server, email, password);
    } catch (error) {
      setProblem(problemText(error));
      setBusy(false);
    }
  };

  return (
    <Card style={{ gap: space.l, padding: space.xl }}>
      <Field
        label="Home address"
        testID="home-address"
        placeholder="https://home.example.com"
        keyboardType="url"
        textContentType="URL"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        value={server}
        onChangeText={setServer}
      />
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
      {problem && <Label color="danger" accessibilityRole="alert">{problem}</Label>}
      <Button label="Sign in" isBusy={busy} disabled={!server.trim() || !email.trim() || !password} onPress={() => void submit()} />
    </Card>
  );
}

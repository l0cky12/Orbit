import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { problemText } from '../../api/client';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { Screen } from '../../ui/Screen';
import { space } from '../../ui/theme';
import { useShare } from '../../ui/use-share';
import { chooseText, MAX_BACKUP_MB } from '../../vault/device';
import { backupName, MIN_PASSPHRASE, savedText } from '../../vault/entries';
import { useVault } from '../../vault/use-vault';
import { VaultField } from '../../vault/VaultField';

function BackupCard() {
  const vault = useVault();
  const { isSharing, share } = useShare();
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const hint = first !== '' && first.length < MIN_PASSPHRASE ? `Use at least ${MIN_PASSPHRASE} characters.` : second !== '' && !first.startsWith(second) ? 'The two are not the same.' : null;

  const backUp = async () => {
    const passphrase = first;
    await share(async () => {
      const content = await vault.backup(passphrase);
      setFirst('');
      setSecond('');
      return { name: backupName(), content };
    });
  };

  return (
    <Card style={styles.card}>
      <Label variant="heading">Back up</Label>
      <Label color="textSoft">Everything in your Vault in one encrypted file. If you forget the passphrase, nobody can open the file, not even Skydocked.</Label>
      <VaultField testID="backup-passphrase" label="Passphrase" isSecret value={first} onChangeText={setFirst} editable={!isSharing} />
      <VaultField testID="backup-again" label="Passphrase again" isSecret value={second} onChangeText={setSecond} editable={!isSharing} />
      {hint !== null && (
        <Label variant="small" color="danger">
          {hint}
        </Label>
      )}
      <Button label="Save backup" icon="square.and.arrow.up" isBusy={isSharing} disabled={first.length < MIN_PASSPHRASE || first !== second} onPress={() => void backUp()} />
    </Card>
  );
}

function RestoreCard() {
  const vault = useVault();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const work = async (run: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await run();
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  };
  const choose = () =>
    work(async () => {
      const chosen = await chooseText(MAX_BACKUP_MB);
      if (!chosen) return;
      setDone(null);
      if ('problem' in chosen) return setProblem(`${chosen.name}: ${chosen.problem}`);
      setFile(chosen);
    });
  const restore = ({ text }: { text: string }) =>
    work(async () => {
      const saved = await vault.restore(text, passphrase);
      haptics.good();
      setFile(null);
      setPassphrase('');
      setDone(savedText(saved));
    });

  return (
    <Card style={styles.card}>
      <Label variant="heading">Restore</Label>
      <Label color="textSoft">Choose a Vault backup. Skydocked adds what is missing and keeps the newer version of anything you already have.</Label>
      {file && (
        <>
          <Label variant="strong" numberOfLines={2}>
            {file.name}
          </Label>
          <VaultField testID="restore-passphrase" label="Passphrase of this backup" isSecret value={passphrase} onChangeText={setPassphrase} editable={!isBusy} />
        </>
      )}
      {problem !== null && (
        <Label variant="small" color="danger" accessibilityRole="alert">
          {problem}
        </Label>
      )}
      {done !== null && <Label color="good">{`Restored. ${done}`}</Label>}
      {file && <Button label="Restore" icon="arrow.counterclockwise" isBusy={isBusy} disabled={passphrase === ''} onPress={() => void restore(file)} />}
      <Button label={file ? 'Choose another file' : 'Choose file'} icon="folder" kind="soft" isBusy={isBusy && !file} disabled={isBusy} onPress={() => void choose()} />
    </Card>
  );
}

export default function VaultBackupScreen() {
  return (
    <Screen title="Backup and restore" lead={<BackButton fallback="/vault" />}>
      <BackupCard />
      <RestoreCard />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
});

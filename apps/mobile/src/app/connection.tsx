import { useRouter } from 'expo-router';
import { ConnectForm } from '../connect/ConnectForm';
import { rememberChoice, useClient } from '../state/app';
import { IconButton } from '../ui/Button';
import { Label } from '../ui/Label';
import { Screen } from '../ui/Screen';

export default function ChangeConnection() {
  const router = useRouter();
  const { url } = useClient();
  return (
    <Screen title="Connection" action={<IconButton icon="xmark" label="Close" onPress={() => router.back()} />}>
      <Label color="textSoft">The app keeps using the current connection until the new one works.</Label>
      <ConnectForm
        address={url}
        submit="Save"
        onConnected={() => {
          rememberChoice(null);
          router.back();
        }}
      />
    </Screen>
  );
}

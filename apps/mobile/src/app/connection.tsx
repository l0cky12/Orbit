import { Redirect, useRouter } from 'expo-router';
import { ConnectForm } from '../connect/ConnectForm';
import { connection, useClient } from '../state/app';
import { IconButton } from '../ui/Button';
import { Label } from '../ui/Label';
import { Screen } from '../ui/Screen';

export default function ChangeConnection() {
  const router = useRouter();
  const { url, account } = useClient();
  if (account) return <Redirect href="/settings" />;
  return (
    <Screen title="Connection" action={<IconButton icon="xmark" label="Close" onPress={() => router.back()} />}>
      <Label color="textSoft">The app keeps using the current connection until the new one works.</Label>
      <ConnectForm
        address={url}
        submit="Save"
        onConnected={() => {
          connection.rememberChoice(null);
          router.back();
        }}
      />
    </Screen>
  );
}

import { useRouter } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import type { Session } from '../../api/schema';
import { nameOf, readConversation } from '../../backup/conversations';
import { htmlFile } from '../../backup/html';
import { useShare } from '../../library/share';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { IconButton } from '../../ui/Button';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';

export default function ExportScreen() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.sessions);
  const { data, error, reload } = resource;
  const { isSharing, share } = useShare();
  const [chosen, setChosen] = useState('');

  const exportChat = (session: Session) => {
    setChosen(session.id);
    void share(async () => {
      const { name, text } = htmlFile(await readConversation(client, session), new Date());
      return { name, content: text };
    });
  };

  return (
    <Screen title="Export one chat" resource={resource} lead={<IconButton icon="chevron.left" label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/backup'))} />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      <Label color="textSoft">Choose a chat to share as a web page. Any browser can open it, but Orbit cannot import it again.</Label>
      {data && data.length > 0 && (
        <Card>
          {data.map((session) => (
            <Row
              key={session.id}
              icon="bubble.left"
              title={nameOf(session)}
              {...(isSharing ? session.id === chosen && { end: <ActivityIndicator size="small" /> } : { onPress: () => exportChat(session) })}
            />
          ))}
        </Card>
      )}
      {data?.length === 0 && <Label color="textSoft">There are no chats to export yet.</Label>}
    </Screen>
  );
}

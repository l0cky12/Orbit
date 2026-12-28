import { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import type { Session } from '../../api/schema';
import { nameOf, readConversation } from '../../backup/conversations';
import { htmlFile } from '../../backup/html';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';
import { useShare } from '../../ui/use-share';

export default function ExportScreen() {
  const client = useClient();
  const resource = useResource(client.sessions);
  const { data, error, reload } = resource;
  const { isSharing, share } = useShare();
  const [chosen, setChosen] = useState('');

  const exportChat = (session: Session) => {
    setChosen(session.id);
    void share(async () => {
      const { name, text } = htmlFile(await readConversation(client, session));
      return { name, content: text };
    });
  };

  return (
    <Screen title="Export one chat" resource={resource} lead={<BackButton fallback="/backup" />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      <Label color="textSoft">Choose a chat to share as a web page. Any browser can open it, but Skydocked cannot import it again.</Label>
      {data && data.length > 0 && (
        <Card>
          {data.map((session) => (
            <Row
              key={session.id}
              icon="bubble.left"
              title={nameOf(session)}
              end={isSharing && session.id === chosen ? <ActivityIndicator size="small" /> : undefined}
              {...(!isSharing && { onPress: () => exportChat(session) })}
            />
          ))}
        </Card>
      )}
      {data?.length === 0 && <Label color="textSoft">There are no chats to export yet.</Label>}
    </Screen>
  );
}

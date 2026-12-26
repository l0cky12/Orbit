import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert } from 'react-native';
import { problemText } from '../api/client';
import { relativeTime } from '../lib/when';
import { useClient } from '../state/app';
import { Button } from '../ui/Button';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { Row } from '../ui/Row';
import { Sheet } from '../ui/Sheet';
import { useShare } from '../ui/use-share';
import { shareLink, type PageFormat, type PageView } from './schema';

type Props = { page: PageView; isOpen: boolean; onClose: () => void; onPickVersion: (version: number | null) => void; onChanged: () => void };

export function PageMenu({ page: { id, version, latest, revisions, share: shared }, isOpen, onClose, onPickVersion, onChanged }: Props) {
  const client = useClient();
  const { isSharing, share } = useShare();
  const [isBusy, setBusy] = useState(false);
  const [copied, setCopied] = useState<'link' | 'markdown' | null>(null);
  const link = shareLink(client.url, shared);

  const attempt = async (title: string, work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      haptics.good();
    } catch (failure) {
      haptics.bad();
      Alert.alert(title, problemText(failure));
    }
    setBusy(false);
  };
  const setShared = (isShared: boolean) =>
    attempt('Could not change the link', async () => {
      await client.sharePage(id, isShared);
      setCopied(null);
      onChanged();
    });
  const copyMarkdown = () =>
    attempt('Could not copy it', async () => {
      await Clipboard.setStringAsync((await client.exportPage(id, version, 'markdown')).text);
      setCopied('markdown');
    });
  const send = (format: PageFormat) =>
    share(async () => {
      const { name, text } = await client.exportPage(id, version, format);
      return { name, content: text };
    });

  return (
    <Sheet title="Page" isOpen={isOpen} onClose={onClose}>
      <Card>
        <Label variant="heading">Link</Label>
        <Label variant="small" color="textSoft">
          Anyone on your tailnet who has the link can read the latest version. They cannot change it, and they do not see your chats or earlier versions.
        </Label>
        {link !== null && (
          <Label variant="mono" selectable testID="page-link">
            {link}
          </Label>
        )}
        {link === null ? (
          <Button label="Create link" icon="link" isBusy={isBusy} onPress={() => void setShared(true)} />
        ) : (
          <>
            <Button label={copied === 'link' ? 'Copied' : 'Copy link'} icon="doc.on.doc" onPress={() => void Clipboard.setStringAsync(link).then(() => setCopied('link'))} />
            <Button label="Turn off link" kind="danger" isBusy={isBusy} onPress={() => void setShared(false)} />
          </>
        )}
      </Card>
      <Card>
        <Label variant="heading">Copy or save</Label>
        <Button label={copied === 'markdown' ? 'Copied' : 'Copy as Markdown'} icon="doc.on.doc" kind="soft" disabled={isBusy} onPress={() => void copyMarkdown()} />
        <Button label="Save or share Markdown" icon="square.and.arrow.up" kind="soft" disabled={isSharing} onPress={() => void send('markdown')} />
        <Button label="Save or share HTML" icon="square.and.arrow.up" kind="soft" disabled={isSharing} onPress={() => void send('html')} />
      </Card>
      <Card>
        <Label variant="heading">History</Label>
        {revisions.map((revision) => (
          <Row
            key={revision.version}
            title={`Version ${revision.version}`}
            detail={`${revision.title} · ${relativeTime(Date.parse(revision.updatedAt))}`}
            isPicked={revision.version === version}
            onPress={() => {
              onPickVersion(revision.version === latest ? null : revision.version);
              onClose();
            }}
          />
        ))}
      </Card>
    </Sheet>
  );
}

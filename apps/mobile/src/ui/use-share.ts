import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { useNavigation } from 'expo-router';
import { shareAsync } from 'expo-sharing';
import { useState } from 'react';
import { Alert } from 'react-native';
import { DaemonError } from '../api/client';
import { haptics } from './haptics';
import { PHONE } from '../lib/phone';

export type SharedFile = { name: string; content: string | AsyncIterable<Uint8Array> };

async function write(file: File, content: SharedFile['content']) {
  file.create();
  if (typeof content === 'string') return file.write(content);
  const handle = file.open();
  try {
    for await (const bytes of content) await handle.writeBytes(bytes);
  } finally {
    handle.close();
  }
}

/** Shares a file from a folder of its own, which exists only until the share sheet closes. */
async function shareFile({ name, content }: SharedFile, isWanted: () => boolean) {
  const folder = new Directory(Paths.cache, 'share', randomUUID());
  folder.create({ intermediates: true });
  try {
    const file = new File(folder, name);
    await write(file, content);
    if (isWanted()) await shareAsync(file.uri);
  } finally {
    folder.delete();
  }
}

/** Opens the iOS share sheet for the file that `make` returns, unless the person left the screen before it was ready. */
export function useShare() {
  const navigation = useNavigation();
  const [isSharing, setSharing] = useState(false);

  const share = async (make: () => SharedFile | Promise<SharedFile>) => {
    setSharing(true);
    try {
      await shareFile(await make(), () => navigation.isFocused());
    } catch (failure) {
      if (!navigation.isFocused()) return;
      haptics.bad();
      Alert.alert('Could not share it', failure instanceof DaemonError ? failure.message : `The file could not be saved on this ${PHONE}. Check its free space and try again.`);
    } finally {
      setSharing(false);
    }
  };
  return { isSharing, share };
}

import { File } from 'expo-file-system';

export const MAX_IMPORT_MB = 8;
export const MAX_BACKUP_MB = 60;

export type PickedText = { name: string; text: string } | { name: string; problem: string };

/** Opens the iOS document picker. iOS gives the app a copy of the file, which holds secrets, so it is deleted as soon as it is read. */
export async function chooseText(maxMb: number): Promise<PickedText | null> {
  const { result: file } = await File.pickFileAsync({ mimeTypes: ['*/*'] });
  if (!file) return null;
  try {
    if (file.size > maxMb * 1_000_000) return { name: file.name, problem: `This file is larger than ${maxMb} MB.` };
    return { name: file.name, text: await file.text() };
  } finally {
    file.delete();
  }
}

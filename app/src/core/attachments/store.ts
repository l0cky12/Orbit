import { MAX_IMAGE_BYTES, toBase64, type CheckedFile } from "./files";

const FILES = "files";

const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function inStore<T>(mode: IDBTransactionMode, work: (files: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const opening = indexedDB.open("orbit-attachments", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(FILES);
  const db = await answer(opening);
  try {
    const transaction = db.transaction(FILES, mode);
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    const [result] = await Promise.all([answer(work(transaction.objectStore(FILES))), done]);
    return result;
  } finally {
    db.close();
  }
}

/** Only the browser build keeps files here. In the desktop app they are in the workspace. */
export async function keepFile({ name }: CheckedFile, data: Blob): Promise<string> {
  const id = [...crypto.getRandomValues(new Uint8Array(4))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const path = `attachments/${id}/${name}`;
  await inStore("readwrite", (files) => files.put(data, path));
  return path;
}

export async function findFile(path: string): Promise<string | undefined> {
  const data: unknown = await inStore("readonly", (files) => files.get(path));
  if (typeof data === "string") return data.length <= Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ? data : undefined;
  if (!(data instanceof Blob) || data.size > MAX_IMAGE_BYTES) return undefined;
  return toBase64(new Uint8Array(await data.arrayBuffer()));
}

export const forgetFile = (path: string) => inStore("readwrite", (files) => files.delete(path));

export const forgetFiles = () => inStore("readwrite", (files) => files.clear());

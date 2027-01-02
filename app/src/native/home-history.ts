import { armor, Decrypter, Encrypter } from "age-encryption";
import { CONVERSATION_FORMAT, EXPORT_VERSION, exportConversation } from "../core/export";
import { readImport } from "../core/import";
import type { World } from "../core/types";

export interface HistorySlot { revision: number; ciphertext: string | null }

export async function encryptChat(world: World, id: string, owner: string, passphrase: string) {
  if (passphrase.trim().length < 16) throw new Error("Choose at least 16 characters.");
  const file = exportConversation(world, id, "json");
  if (!file || file.warning || file.parts) throw new Error("Open a complete chat under 2 MiB or use file export.");
  // Validate and project to the read-only import schema before transmission.
  const parsed = await readImport(new Blob([file.text]), 2);
  if (!parsed.ok || !parsed.conversations[0]) throw new Error("Invalid copy.");
  const chat = { format: CONVERSATION_FORMAT, version: EXPORT_VERSION, ...parsed.conversations[0] };
  const encrypt = new Encrypter();
  encrypt.setPassphrase(passphrase);
  return armor.encode(await encrypt.encrypt(JSON.stringify({ owner, chat })));
}

export async function decryptChat(ciphertext: string, owner: string, passphrase: string) {
  const data = armor.decode(ciphertext);
  // Only accept our writer's work factor, regardless of what a peer requests.
  if (!/^age-encryption.org\/v1\n-> scrypt [A-Za-z0-9+/]{22} 18\n/.test(new TextDecoder().decode(data.subarray(0, 96)))) {
    throw new Error("Unsupported copy.");
  }
  const decrypt = new Decrypter();
  decrypt.addPassphrase(passphrase);
  const result = JSON.parse(await decrypt.decrypt(data, "text"));
  if (result?.owner !== owner || !result.chat) throw new Error("Wrong account.");
  const parsed = await readImport(new Blob([typeof result.chat === "string" ? result.chat : JSON.stringify(result.chat)]), 2);
  if (!parsed.ok || parsed.conversations.length !== 1 || !parsed.conversations[0]) throw new Error("Invalid copy.");
  return parsed.conversations[0];
}

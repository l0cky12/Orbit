import { randomBytes } from 'node:crypto';
import { errorMessage } from './logger.js';
import { RequestRejected, type ImageBlock, type Message, type ModelReply, type ModelRequest, type Provider, type UserBlock } from './provider.js';
import type { Workspace } from './workspace.js';

const MAX_FILE_BYTES = 10_000_000;
export const MAX_FILE_CHARS = Math.ceil(MAX_FILE_BYTES / 3) * 4;
const MAX_NAME_CHARS = 60;
const IMAGE_BUDGET = { count: 10, bytes: 12_000_000 };

/* The app writes one such line in the message for each file. See app/src/core/attachments/files.ts. */
const FILE_LINE = /^Attached file: (attachments\/[0-9a-f]{8}\/[^/]+) \((image\/(?:gif|jpeg|png|webp)|application\/pdf|text\/plain), [^()]+\)$/;

function safeName(name: string): string {
  const plain = [...name.replace(/[\p{C}\p{Zl}\p{Zp}/\\]/gu, '_')].slice(-MAX_NAME_CHARS).join('');
  return plain.replace(/^(?=[.\s])/, '_') || 'file';
}

/* Only the lines at the end of a message are its files. Elsewhere such a line is text that somebody wrote or pasted. */
function imagesNamedIn(text: string): { path: string; mediaType: ImageBlock['mediaType'] }[] {
  const lines = text.split('\n');
  const end = lines.findLastIndex((line) => line.trim() !== '' && !FILE_LINE.test(line));
  return lines.slice(end + 1).flatMap((line) => {
    const [, path = '', type = ''] = FILE_LINE.exec(line) ?? [];
    return type.startsWith('image/') ? [{ path, mediaType: type as ImageBlock['mediaType'] }] : [];
  });
}

export class Attachments {
  readonly #workspace: Workspace;

  constructor(workspace: Workspace) {
    this.#workspace = workspace;
  }

  async save(name: string, content: Uint8Array): Promise<string> {
    const path = `attachments/${randomBytes(4).toString('hex')}/${safeName(name)}`;
    await this.#workspace.write(path, content);
    return path;
  }

  /*
   * A model that cannot take an image refuses the whole request, and would refuse every later turn. The second try has no images.
   * A CLI has no error code for that, so its message decides.
   * When that fails too, the first error stands, because the engine shortens a conversation that was refused.
   */
  async complete(provider: Provider, request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    const images = await this.#imagesIn(request.messages);
    if (images.size === 0) return provider.complete(request, signal);
    const adding = (blocks: (images: ImageBlock[]) => UserBlock[]) => ({
      ...request,
      messages: request.messages.map((message): Message => {
        const found = images.get(message);
        return found && message.role === 'user' ? { role: 'user', content: [...message.content, ...blocks(found)] } : message;
      }),
    });
    try {
      return await provider.complete(adding((found) => found), signal);
    } catch (refusal) {
      if (!(refusal instanceof RequestRejected) && !/\bimages?\b/i.test(errorMessage(refusal))) throw refusal;
      return provider.complete(adding(() => [{ type: 'text', text: 'The attached images could not be shown to you.' }]), signal).catch(() => {
        throw refusal;
      });
    }
  }

  /* Newest first, so that the budget drops the oldest images. */
  async #imagesIn(messages: Message[]): Promise<Map<Message, ImageBlock[]>> {
    const images = new Map<Message, ImageBlock[]>();
    let { count, bytes } = IMAGE_BUDGET;
    for (const message of messages.toReversed()) {
      if (message.role !== 'user') continue;
      const named = message.content.flatMap((block) => (block.type === 'text' ? imagesNamedIn(block.text) : []));
      for (const { path, mediaType } of named.toReversed()) {
        if (count === 0) return images;
        const file = await this.#workspace.read(path, bytes).catch(() => null);
        if (!file || file.truncated) continue;
        count -= 1;
        bytes -= file.bytes.length;
        const image: ImageBlock = { type: 'image', mediaType, data: file.bytes.toString('base64') };
        images.set(message, [image, ...(images.get(message) ?? [])]);
      }
    }
    return images;
  }
}

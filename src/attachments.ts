import { randomBytes } from 'node:crypto';
import { RequestRejected, type ImageBlock, type Message, type ModelReply, type ModelRequest, type Provider, type UserBlock } from './provider.js';
import type { Workspace } from './workspace.js';

const MAX_FILE_BYTES = 10_000_000;
export const MAX_FILE_CHARS = Math.ceil(MAX_FILE_BYTES / 3) * 4;
const MAX_NAME_CHARS = 60;
const IMAGE_BUDGET = { count: 10, bytes: 12_000_000 };

/* The app writes one such line in the message for each file. See app/src/core/attachments/files.ts. */
const IMAGE_LINE = /^Attached file: (attachments\/[0-9a-f]{8}\/[^/\n]+) \((image\/(?:gif|jpeg|png|webp)), [^()\n]+\)$/gm;

function safeName(name: string): string {
  const plain = name.replace(/[\p{C}\p{Zl}\p{Zp}/\\]/gu, '_').replace(/^[.\s]+/, '');
  return [...plain].slice(-MAX_NAME_CHARS).join('') || 'file';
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

  /* A model that cannot take an image refuses the whole request, and would refuse every later turn. The second try has no images. */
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
    } catch (error) {
      if (!(error instanceof RequestRejected)) throw error;
      return provider.complete(adding(() => [{ type: 'text', text: 'The attached images could not be shown to you.' }]), signal);
    }
  }

  /* Newest first, so that the budget drops the oldest images. */
  async #imagesIn(messages: Message[]): Promise<Map<Message, ImageBlock[]>> {
    const images = new Map<Message, ImageBlock[]>();
    let { count, bytes } = IMAGE_BUDGET;
    for (const message of messages.toReversed()) {
      if (message.role !== 'user') continue;
      const lines = message.content.flatMap((block) => (block.type === 'text' ? [...block.text.matchAll(IMAGE_LINE)] : []));
      for (const [, path = '', mediaType] of lines.toReversed()) {
        if (count === 0) return images;
        const file = await this.#workspace.read(path, bytes).catch(() => null);
        if (!file || file.truncated) continue;
        count -= 1;
        bytes -= file.bytes.length;
        const image: ImageBlock = { type: 'image', mediaType: mediaType as ImageBlock['mediaType'], data: file.bytes.toString('base64') };
        images.set(message, [image, ...(images.get(message) ?? [])]);
      }
    }
    return images;
  }
}

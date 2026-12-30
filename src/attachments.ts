import { randomBytes } from 'node:crypto';
import { CliProvider } from './cli-provider.js';
import { errorMessage } from './logger.js';
import { RequestRejected, type ImageBlock, type Message, type ModelReply, type ModelListener, type ModelRequest, type Provider, type UserBlock } from './provider.js';
import type { Workspace } from './workspace.js';

const MAX_NAME_CHARS = 60;
export const SCREENSHOT_TOOL = 'browser_screenshot';
const IMAGE_BUDGET = { count: 10, bytes: 12_000_000 };

/* The app writes one such line in the message for each file. See app/src/core/attachments/files.ts. */
const FILE_LINE = /^Attached file: (attachments\/[0-9a-f]{8}\/[^/]+) \((image\/(?:gif|jpeg|png|webp)|application\/(?:pdf|octet-stream)|text\/plain), [^()]+\)$/;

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

/** Every file that a message of the user brings along. */
export const filesNamedIn = (text: string) => text.split('\n').flatMap((line) => FILE_LINE.exec(line)?.[1] ?? []);

type NamedImage = { path: string; image: ImageBlock | null };

const notShown = (path: string): UserBlock => ({ type: 'text', text: `The image ${path} could not be shown to you.` });

/* A CLI has no error code for a refused image, so its message decides. An API has one, and its other errors can mention images too. */
const refusesImages = (provider: Provider, error: unknown) =>
  error instanceof RequestRejected || (provider instanceof CliProvider && /\bimages?\b/i.test(errorMessage(error)));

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
   * When that fails too, the first error stands, because the engine shortens a conversation that was refused.
   */
  async complete(provider: Provider, request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    const named = await this.#imagesIn(request.messages);
    const adding = (block: (image: NamedImage) => UserBlock): ModelRequest => ({
      ...request,
      messages: request.messages.map((message) => {
        const images = named.get(message);
        return images && message.role === 'user' ? { role: 'user', content: [...message.content, ...images.map(block)] } : message;
      }),
    });
    try {
      return await provider.complete(adding(({ path, image }) => image ?? notShown(path)), signal, listener);
    } catch (refusal) {
      const hadImages = [...named.values()].flat().some(({ image }) => image);
      if (signal.aborted || !hadImages || !refusesImages(provider, refusal)) throw refusal;
      return provider.complete(adding(({ path }) => notShown(path)), signal, listener).catch(() => {
        throw refusal;
      });
    }
  }

  /* Newest first, so that the budget drops the oldest images. */
  async #imagesIn(messages: Message[]): Promise<Map<Message, NamedImage[]>> {
    const images = new Map<Message, NamedImage[]>();
    // Only agentd writes the result of this tool. The result of another tool can hold such a line as text from anywhere.
    const screenshots = new Set(messages.flatMap(({ content }) => content.flatMap((block) => (block.type === 'tool_use' && block.name === SCREENSHOT_TOOL ? [block.id] : []))));
    let { count, bytes } = IMAGE_BUDGET;
    for (const message of messages.toReversed()) {
      if (message.role !== 'user') continue;
      const named = message.content.flatMap((block) => {
        if (block.type === 'text') return imagesNamedIn(block.text);
        return block.type === 'tool_result' && screenshots.has(block.tool_use_id) ? imagesNamedIn(block.content) : [];
      });
      for (const { path, mediaType } of named.toReversed()) {
        const file = count > 0 ? await this.#workspace.read(path, bytes).catch(() => null) : null;
        let image: ImageBlock | null = null;
        if (file && !file.truncated) {
          count -= 1;
          bytes -= file.bytes.length;
          image = { type: 'image', mediaType, data: file.bytes.toString('base64') };
        }
        images.set(message, [{ path, image }, ...(images.get(message) ?? [])]);
      }
    }
    return images;
  }
}

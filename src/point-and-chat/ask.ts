import { z } from 'zod';
import { IMAGE_TYPES, type Provider } from '../provider.js';
import { readAnswer, type ScreenAnswer } from './annotations.js';
import { SCREEN_PROMPT } from './prompt.js';

const MAX_IMAGE_CHARS = 5_000_000;

export const ScreenQuestion = z.strictObject({
  question: z.string().trim().min(1).max(2_000),
  image: z.strictObject({ mediaType: z.enum(IMAGE_TYPES), data: z.base64().min(1).max(MAX_IMAGE_CHARS) }),
});
export const MAX_QUESTION_BYTES = MAX_IMAGE_CHARS + 65_536;

export async function askAboutScreen(provider: Provider, { question, image }: z.infer<typeof ScreenQuestion>, signal: AbortSignal): Promise<ScreenAnswer> {
  const reply = await provider.complete(
    {
      system: SCREEN_PROMPT,
      tools: [],
      messages: [{ role: 'user', content: [{ type: 'image', ...image }, { type: 'text', text: question }] }],
      allowTools: false,
    },
    signal,
  );
  if (reply.stopReason === 'refusal') throw new Error('the model declined to answer');
  if (reply.stopReason === 'max_tokens') throw new Error('the answer was cut off: ask for something shorter');
  return readAnswer(reply.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(''));
}

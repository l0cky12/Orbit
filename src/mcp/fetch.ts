export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('the server sent an answer that is not JSON');
  }
}

export function guarded(response: Response): Response {
  if (!response.body) return response;
  let size = 0;
  const cap = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE_BYTES) controller.error(new Error(`the server sent more than ${MAX_RESPONSE_BYTES} bytes in one answer`));
      else controller.enqueue(chunk);
    },
  });
  const answer = new Response(response.body.pipeThrough(cap), response);
  return Object.assign(answer, { json: async () => parse(await answer.text()) });
}

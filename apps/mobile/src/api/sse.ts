export type SseReader = (text: string) => string[];

/** Takes the text of a stream in pieces of any size and returns the data of each event that is complete. */
export function sseReader(): SseReader {
  let unfinished = '';
  return (text) => {
    const frames = (unfinished + text).replaceAll('\r\n', '\n').split('\n\n');
    unfinished = frames.pop() ?? '';
    return frames.flatMap((frame) => {
      const data = frame.split('\n').flatMap((line) => (line.startsWith('data:') ? [line.slice('data:'.length).replace(/^ /, '')] : []));
      return data.length > 0 ? [data.join('\n')] : [];
    });
  };
}

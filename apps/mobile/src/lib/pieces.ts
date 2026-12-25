const PIECE = 4_000;

const splitsPair = (text: string, at: number) => /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(at - 1, at + 1));

/** Splits a long text into pieces to show one below the other, because iOS draws nothing for one that is too tall. Cuts at the ends of lines when it can. */
export function piecesOf(text: string, size = PIECE): string[] {
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > size) {
    const line = text.lastIndexOf('\n', start + size);
    const isAtLine = line > start;
    let end = isAtLine ? line : start + size;
    if (!isAtLine && splitsPair(text, end)) end -= 1;
    pieces.push(text.slice(start, end));
    start = isAtLine ? end + 1 : end;
  }
  pieces.push(text.slice(start));
  return pieces;
}

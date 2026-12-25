import { useMemo } from 'react';
import { View } from 'react-native';
import { piecesOf } from '../lib/pieces';
import { Capped } from './Capped';
import { Label, type LabelProps } from './Label';
import { Markdown } from './Markdown';

const PIECES = 20;
const MAX_MARKDOWN = 40_000;

/** Text of any length. */
export function LongText({ text, ...look }: { text: string } & Pick<LabelProps, 'variant' | 'color'>) {
  const pieces = useMemo(() => piecesOf(text), [text]);
  return (
    <Capped items={pieces} step={PIECES}>
      {(shown) => (
        <View>
          {shown.map((piece, index) => (
            <Label key={index} selectable {...look}>
              {piece}
            </Label>
          ))}
        </View>
      )}
    </Capped>
  );
}

/** Markdown of any length. A very long one shows as plain text, because its blocks would take too long to draw. */
export const LongMarkdown = ({ text }: { text: string }) => (text.length > MAX_MARKDOWN ? <LongText text={text} /> : <Markdown text={text} />);

import { useTheme } from '../ui/theme';

const light = {
  background: '#F4F1EB', field: '#EBE6DE', picked: '#FFFCF8', pickedEdge: '#DDD6CB',
  text: '#1A1917', textSoft: '#6B655C', textFaint: '#78726A', line: '#E4DDD2', accent: '#6D5EF6',
  bar: '#FFFCF8', accentText: '#5142CF', accentFill: '#6555EE',
};
const dark: typeof light = {
  background: '#12110F', field: '#24221E', picked: '#2A2824', pickedEdge: '#3A3732',
  text: '#F4F1EB', textSoft: '#A39E94', textFaint: '#918B81', line: '#2E2C28', accent: '#8B7CFF',
  bar: '#1C1B18', accentText: '#B0A6FF', accentFill: '#6555EE',
};

/** The warm colours of the Bot list. */
export const usePalette = () => (useTheme().isDark ? dark : light);

const TONES: Readonly<Record<string, string>> = {
  white: '#F7F7F5', brown: '#B98250', red: '#FF6B6B', orange: '#FF8A3D', amber: '#FFB23E', green: '#3DDC84',
  teal: '#2EC4B6', blue: '#5B9DFF', purple: '#9B8AFB', pink: '#FF5CA8', grey: '#8D8D93',
};
const SPARE = ['green', 'purple', 'blue', 'orange', 'pink', 'teal'] as const;

/** A Bot without a saved colour gets the same one each time. */
export const toneOf = (color: string, spare: number): string => TONES[color] ?? TONES[SPARE[spare % SPARE.length]!]!;

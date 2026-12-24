import { useColorScheme } from 'react-native';

const dark = {
  isDark: true,
  sky: '#0f111a',
  glowLow: '#203a56',
  glowHigh: '#382e55',
  glass: '#22273bb8',
  glassEdge: '#ffffff20',
  wash: '#ffffff0c',
  key: '#ffffff14',
  text: '#f5f5f5',
  textSoft: '#b4b7c2',
  textFaint: '#9195a3',
  solid: '#f5f5f5',
  solidText: '#161616',
  accent: '#93bcff',
  accentFill: '#116dd2',
  pick: '#93bcff20',
  good: '#7edbb0',
  goodFill: '#4cbe871a',
  warn: '#ffc46b',
  warnFill: '#ffb0401f',
  danger: '#ff7a7a',
  dangerFill: '#ff5c5c1f',
  stop: '#d72d38',
  code: '#0b0d15b0',
};
export type Theme = typeof dark;

const light: Theme = {
  isDark: false,
  sky: '#f7f8fd',
  glowLow: '#d5e6fa',
  glowHigh: '#e6defa',
  glass: '#ffffffc9',
  glassEdge: '#1b275024',
  wash: '#1b27500d',
  key: '#1b275012',
  text: '#1c1c1c',
  textSoft: '#545866',
  textFaint: '#666a78',
  solid: '#1c1c1c',
  solidText: '#ffffff',
  accent: '#0b4c9c',
  accentFill: '#116dd2',
  pick: '#1a7bf01f',
  good: '#0f7049',
  goodFill: '#1d9c6420',
  warn: '#8a5200',
  warnFill: '#fa971626',
  danger: '#c02323',
  dangerFill: '#d92d2d17',
  stop: '#d72d38',
  code: '#eef0f7',
};

export const useTheme = (): Theme => (useColorScheme() === 'light' ? light : dark);

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32 } as const;
export const radius = { chip: 10, bubble: 20, card: 24, round: 999 } as const;
/** Apple's smallest comfortable touch target. */
export const TOUCH = 44;

import { z } from 'zod';

export const CHANGE_SETTING = 'change_setting';
export const REQUEST_SETTING_CHANGE = 'request_setting_change';

const Bot = z.string().trim().min(1).max(200).optional().describe('The id or the name of a Bot. Leave it out for yourself.');
const On = z.boolean();
const Setting = <Name extends string, Shape extends z.ZodRawShape>(name: Name, about: string, shape: Shape) => z.strictObject({ setting: z.literal(name), ...shape }).describe(about);

/** Changes that only alter how the app looks, sounds or lists Bots. */
export const Look = z.discriminatedUnion('setting', [
  Setting('primary_bot', 'Make a Bot the default Bot, also called the primary Bot, which has the star. The app opens on it, and uses it when no Bot was chosen', { bot: Bot }),
  Setting('bot_pinned', 'Pin a Bot at the top of the sidebar, or unpin it', { bot: Bot, value: On }),
  Setting('theme', 'The app theme', { value: z.enum(['system', 'light', 'dark']) }),
  Setting('accent', 'The accent color', { value: z.enum(['Bot color', 'Red', 'Orange', 'Amber', 'Green', 'Teal', 'Blue', 'Purple', 'Pink']) }),
  Setting('density', 'The space between messages and list rows', { value: z.enum(['cozy', 'compact']) }),
  Setting('send_key', 'The key that sends a message', { value: z.enum(['enter', 'ctrl_enter']) }),
  Setting('sound', 'The sound of desktop notifications', { value: On }),
]);

/** Changes that can hide something from the user, or alter what a Bot is called. */
export const Careful = z.discriminatedUnion('setting', [
  Setting('notifications', 'Desktop notifications. When they are off, the user can miss an approval', { value: On }),
  Setting('bot_name', 'The name of a Bot', { bot: Bot, value: z.string().trim().min(1).max(40).regex(/^[^\p{Cc}]+$/u) }),
]);

export type Change = z.infer<typeof Look> | z.infer<typeof Careful>;
export type SettingName = Change['setting'];
/** What the desktop applies. The Bot is always its id. */
export type DesktopChange = { id: string; setting: SettingName; bot?: string; value?: string | boolean };

const LABEL: Record<SettingName, string> = {
  primary_bot: 'the default Bot',
  bot_pinned: 'the pin',
  theme: 'the theme',
  accent: 'the accent color',
  density: 'the density',
  send_key: 'the key that sends a message',
  sound: 'the notification sound',
  notifications: 'desktop notifications',
  bot_name: 'the name',
};

const Text = z.string().max(200);
/** What the desktop shows now. It has no field for a secret, an account or a user name. */
export const Shown = z.strictObject({
  primaryBot: Text.nullable(),
  pinnedBots: z.array(Text).max(200),
  theme: Text,
  accent: Text,
  density: Text,
  sendKey: Text,
  sound: On,
  notifications: On,
});
export type Shown = z.infer<typeof Shown>;

const worded = (value: string | boolean) => (typeof value === 'boolean' ? (value ? 'on' : 'off') : value.replace('_', ' '));
type NameOf = (id: string) => string;

function valueNow({ setting, bot }: Omit<DesktopChange, 'id'>, shown: Shown, nameOf: NameOf): string {
  switch (setting) {
    case 'primary_bot':
      return shown.primaryBot === null ? 'none' : nameOf(shown.primaryBot);
    case 'bot_pinned':
      return worded(shown.pinnedBots.includes(bot ?? ''));
    case 'bot_name':
      return nameOf(bot ?? '');
    case 'send_key':
      return worded(shown.sendKey);
    default:
      return worded(shown[setting]);
  }
}

/** Such as "the theme from light to dark". */
export function sentence(change: Omit<DesktopChange, 'id'>, shown: Shown | null, nameOf: NameOf): string {
  const { setting, bot, value } = change;
  const what = setting === 'bot_pinned' || setting === 'bot_name' ? `${LABEL[setting]} of ${nameOf(bot ?? '')}` : LABEL[setting];
  const next = setting === 'primary_bot' ? nameOf(bot ?? '') : worded(value ?? '');
  return shown ? `${what} from ${valueNow(change, shown, nameOf)} to ${next}` : `${what} to ${next}`;
}

export const isShown = (change: Omit<DesktopChange, 'id'>, shown: Shown, nameOf: NameOf): boolean =>
  valueNow(change, shown, nameOf) === (change.setting === 'primary_bot' ? nameOf(change.bot ?? '') : worded(change.value ?? ''));

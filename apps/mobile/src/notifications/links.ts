export type AppLink = { kind: 'bot' | 'chat' | 'card'; id: string };

const APP_LINK = /^(?:skydocked|orbit):/i;
const LINK = /^(?:skydocked|orbit):\/\/(bot|chat|card)\/([^/?#]+)\/?(?:[?#].*)?$/i;
const MAX_ID = 300;

/** Any app or web page can open a link, so a link only names something to show. It never carries text to send. */
export function parseLink(url: unknown): AppLink | null {
  const [, kind = '', encoded = ''] = (typeof url === 'string' && LINK.exec(url.trim())) || [];
  let id: string;
  try {
    id = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  /* iOS turns a broken escape such as %A into %25A, so a percent sign in an id means that the link was malformed. */
  if (!id || id.length > MAX_ID || /^\.+$/.test(id) || /[\p{C}\s/\\%]/u.test(id)) return null;
  return { kind: kind.toLowerCase() as AppLink['kind'], id };
}

export const pathOf = ({ kind, id }: AppLink): string => (kind === 'chat' ? `/chat/${encodeURIComponent(id)}` : `/open/${kind}/${encodeURIComponent(id)}`);

/** An unknown Skydocked link opens the first screen at launch, and changes nothing while the app runs. Expo Go has a scheme of its own, which stays as it is. */
export function redirectLink(url: string, isLaunch: boolean): string | null {
  if (!APP_LINK.test(url)) return url;
  const link = parseLink(url);
  if (link) return pathOf(link);
  return isLaunch ? '/' : null;
}

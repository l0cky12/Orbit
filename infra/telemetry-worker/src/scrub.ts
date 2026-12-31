import type { Frame } from './report';

const REDACTED = '[redacted]';

const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/;
const SOURCE_FILE = /^([A-Za-z_][\w-]{0,63})\.(?:rs|[cm]?[jt]s|[jt]sx)$/;
const IPV6_GROUP = /^[\da-f]{1,4}$/i;
const TOKEN = /^(?:gh[oprsu]_|github_pat_|glpat-|[spr]k[_-]|xox[a-z]-|xai-|AKIA|ASIA|AIza|ya29|eyJ)[\w-]{12,}$/;

// Tokens, hashes, and phone numbers can have the shape of an identifier, but they contain more digits than a real name.
function looksSecret(name: string): boolean {
  const digits = name.replace(/\D/g, '').length;
  return TOKEN.test(name) || digits > 4 || (name.length >= 20 && digits > 2);
}

/**
 * Keeps a name such as `TypeError` or `skydocked::agent::{{closure}}`, and redacts everything else.
 * A dot is never allowed, because `db.corp.example` and `Config.load` have the same shape.
 */
export function scrubName(value: string): string {
  const segments = value.split('::');
  const isName = segments.every((segment) => segment === '{{closure}}' || (IDENTIFIER.test(segment) && !looksSecret(segment)));
  const isAddress = segments.length > 1 && segments.every((segment) => IPV6_GROUP.test(segment));
  return isName && !isAddress ? value : REDACTED;
}

function scrubFile(value: string): string {
  const name = value.split(/[\\/]/).at(-1) ?? '';
  const stem = SOURCE_FILE.exec(name)?.[1];
  return stem && !looksSecret(stem) ? name : REDACTED;
}

export function stackSignature(stack: Frame[]): string {
  return stack
    .map(({ function: name, file, line }) => {
      const location = [file && scrubFile(file), line].filter((part) => part !== undefined).join(':');
      return location ? `${scrubName(name)} (${location})` : scrubName(name);
    })
    .join('\n');
}

import { describe, it } from 'vitest';
import { parseCsv } from '../src/vault/csv.js';
import type { Fields } from '../src/vault/entries.js';
import { readImport } from '../src/vault/imports.js';
import { totpCode, TotpText, type Totp } from '../src/vault/totp.js';

const rowsOf = (text: string, saved: Fields[] = []) => readImport(text, saved).rows;
const summary = (text: string, saved: Fields[] = []) => rowsOf(text, saved).map(({ title, status }) => [title, status]);
const envOf = (text: string) => Object.fromEntries(rowsOf(text).map(({ title, fields }) => [title, fields?.category === 'api_key' ? fields.value : null]));

describe('2FA codes', () => {
  const secrets = {
    sha1: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    sha256: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA',
    sha512: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA',
  };

  const VECTORS = [
    [59, '94287082', '46119246', '90693936'],
    [1_111_111_109, '07081804', '68084774', '25091201'],
    [1_111_111_111, '14050471', '67062674', '99943326'],
    [1_234_567_890, '89005924', '91819424', '93441116'],
    [2_000_000_000, '69279037', '90698825', '38618901'],
    [20_000_000_000, '65353130', '77737706', '47863826'],
  ] as const;

  it.for(VECTORS)('match RFC 6238, appendix B, at %i seconds', ([seconds, ...codes], { expect }) => {
    const algorithms = ['sha1', 'sha256', 'sha512'] as const;
    expect(algorithms.map((algorithm) => totpCode({ secret: secrets[algorithm], algorithm, digits: 8, period: 30 }, seconds * 1_000).code)).toEqual(codes);
  });

  it('count down to the next code', ({ expect }) => {
    const totp: Totp = { secret: secrets.sha1, algorithm: 'sha1', digits: 6, period: 30 };
    expect(totpCode(totp, 59_000)).toEqual({ code: '287082', secondsLeft: 1, period: 30 });
    expect(totpCode(totp, 60_000).secondsLeft).toBe(30);
  });

  it('take a setup key as a site shows it, or an otpauth link', ({ expect }) => {
    const plain = { secret: secrets.sha1, algorithm: 'sha1', digits: 6, period: 30 };
    expect(TotpText.parse(' gezd gnbv gy3t qojq gezd gnbv gy3t qojq ')).toEqual(plain);
    expect(TotpText.parse(`otpauth://totp/GitHub:ana?secret=${secrets.sha1}&issuer=GitHub`)).toEqual(plain);
    expect(TotpText.parse(`otpauth://totp/x?secret=${secrets.sha1}&algorithm=SHA256&digits=8&period=60`)).toEqual({ ...plain, algorithm: 'sha256', digits: 8, period: 60 });
    for (const wrong of ['', '123456', 'hello, world', 'otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ&counter=1', 'otpauth://totp/x', 'otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&digits=99']) expect(TotpText.safeParse(wrong).success).toBe(false);
  });
});

describe('a .env file', () => {
  it('reads quotes, comments, export, several lines and Windows line ends', ({ expect }) => {
    const text = ['\uFEFF# a comment, with a comma', 'PLAIN=one', 'export EXPORTED = two', 'DOUBLE="a\\nb \\"c\\""', "SINGLE='x\\n#y'", 'NOTE=three # why', 'HASH=ab#cd', 'EQUALS=a=b==', 'PEM="-----BEGIN KEY-----', 'abc', '-----END KEY-----"', 'not a line', 'LAST=end'].join('\r\n');
    expect(envOf(text)).toEqual({ PLAIN: 'one', EXPORTED: 'two', DOUBLE: 'a\nb "c"', SINGLE: 'x\\n#y', NOTE: 'three', HASH: 'ab#cd', EQUALS: 'a=b==', PEM: '-----BEGIN KEY-----\nabc\n-----END KEY-----', LAST: 'end' });
  });

  it('skips blanks and wrong names, marks repeats, and knows the provider of a key', ({ expect }) => {
    const text = 'A_KEY=dummy-value-1\nBLANK=\nQUOTED=""\nSPACES="  "\nONLY=# note\nWITH-DASH=dummy\nA_KEY=dummy-value-1\nA_KEY=dummy-value-2\nHCLOUD_TOKEN=dummy-value-3';
    expect(summary(text)).toEqual([['A_KEY', 'duplicate'], ['BLANK', 'skipped'], ['QUOTED', 'skipped'], ['SPACES', 'skipped'], ['ONLY', 'skipped'], ['WITH-DASH', 'skipped'], ['A_KEY', 'duplicate'], ['A_KEY', 'new'], ['HCLOUD_TOKEN', 'new']]);
    expect(rowsOf(text).at(-2)?.fields).toMatchObject({ value: 'dummy-value-2' });
    expect(rowsOf(text).at(-1)?.fields).toMatchObject({ provider: 'hetzner' });
  });

  it('does not tick settings, because hiding them would garble chats', ({ expect }) => {
    const settings = ['NODE_ENV=production', 'PORT=3000', 'HOST=localhost:8080', 'URL=https://example.com/api', 'DEBUG=true', 'MAIL=me@example.com', 'DIR=/var/lib/app'];
    const secrets = ['TOKEN=ghp_dummy0123456789', 'DB=postgres://user:pa55@db.example.com/app', 'RANDOM=qhfkeoxnvbzlrytuwpasdgmcieqhfkeoxnvbzlrytu'];
    expect(rowsOf(settings.join('\n')).filter(({ isSuggested }) => isSuggested)).toEqual([]);
    expect(rowsOf(secrets.join('\n')).filter(({ isSuggested }) => !isSuggested)).toEqual([]);
  });

  it('refuses text that is neither', ({ expect }) => {
    for (const text of ['hello', 'a,b,c\n1,2,3', 'name,link\nx,https://a.example/?b=c']) expect(() => rowsOf(text)).toThrow("can't read this");
  });
});

describe('a password export', () => {
  it('reads quoted commas, quotes and line breaks', ({ expect }) => {
    expect(parseCsv('\uFEFFa,"b,1","say ""hi"""\r\n"two\nlines",,x\n\n,,\n')).toEqual([['a', 'b,1', 'say "hi"'], ['two\nlines', '', 'x']]);
  });

  it('reads 1Password', ({ expect }) => {
    const text = [
      'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes',
      'GitHub,https://github.com/login,ana,"dummy,pass""1",otpauth://totp/GitHub?secret=GEZDGNBVGY3TQOJQ,true,false,work,"two\nlines"',
      'Empty,https://empty.example,ana,,,false,false,,',
      'GitHub,https://github.com/login,ana,"dummy,pass""1",,false,false,,',
      'Odd,https://odd.example,ana,dummy-pass-2,not a key,false,false,,',
    ].join('\n');
    const { source, rows } = readImport(text, []);
    expect(source).toBe('1password');
    expect(rows.map(({ title, detail, status }) => [title, detail, status])).toEqual([
      ['GitHub', 'ana · github.com', 'new'],
      ['Empty', 'ana · empty.example', 'skipped'],
      ['GitHub', 'ana · github.com', 'duplicate'],
      ['Odd', 'ana · odd.example', 'new'],
    ]);
    expect(rows[0]?.fields).toMatchObject({ password: 'dummy,pass"1', totp: { secret: 'GEZDGNBVGY3TQOJQ' } });
    expect(rows[3]).toMatchObject({ note: expect.stringContaining('2FA'), fields: { totp: null } });
  });

  it('reads Bitwarden', ({ expect }) => {
    const text = [
      'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp',
      ',,login,Shop,,,0,"https://shop.example/a,https://m.shop.example",ana,dummy-pass-1,GEZDGNBVGY3TQOJQ',
      ',,note,Wifi,the note,,0,,,,',
      ',,login,Blank,,,0,https://blank.example,ana,,',
    ].join('\n');
    const { source, rows } = readImport(text, []);
    expect(source).toBe('bitwarden');
    expect(rows.map(({ title, status, note }) => [title, status, note])).toEqual([['Shop', 'new', ''], ['Wifi', 'skipped', 'Not a login'], ['Blank', 'skipped', 'No password']]);
    expect(rows[0]?.fields).toMatchObject({ url: 'https://shop.example/a', username: 'ana', password: 'dummy-pass-1', totp: { digits: 6 } });
  });

  it('reads Chrome, and compares it with what is saved', ({ expect }) => {
    const saved: Fields = { category: 'login', title: 'Shop', url: 'https://www.shop.example/', username: 'ana', password: 'dummy-pass-1', totp: null };
    const text = [
      'name,url,username,password,note',
      'shop.example,https://shop.example/signin,ana,dummy-pass-1,',
      'shop.example,https://shop.example/signin,bo,dummy-pass-2,',
      ',https://plain.example/,cy,dummy-pass-3,',
      'shop.example,https://shop.example/signin,ANA,dummy-pass-4,',
      'phone,android://hash==@com.example.app/,di,dummy-pass-5,',
      'phone,android://hash==@com.example.app/,di,dummy-pass-6,',
      'shop.example,https://shop.example/signin,ana,dummy-pass-1,',
    ].join('\r\n');
    const { source } = readImport(text, [saved]);
    expect(source).toBe('chrome');
    expect(summary(text, [saved])).toEqual([['shop.example', 'duplicate'], ['shop.example', 'new'], ['plain.example', 'new'], ['shop.example', 'changed'], ['phone', 'new'], ['phone', 'changed'], ['shop.example', 'duplicate']]);
    expect(rowsOf(text, [saved]).slice(-3).map(({ note }) => note)).toEqual(['', 'Replaces the row above', 'Already saved']);
  });
});

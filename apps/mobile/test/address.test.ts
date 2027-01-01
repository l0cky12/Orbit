import { expect, test } from 'vitest';
import { parseAddress } from '../src/api/address';

test.each([
  ['100.101.102.103', 'http://100.101.102.103:7718'],
  ['  100.101.102.103:9000/ ', 'http://100.101.102.103:9000'],
  ['cafe:8000', 'http://cafe:8000'],
  ['cafe:8000/', 'http://cafe:8000'],
  ['cafe', 'http://cafe:7718'],
  ['[::1]:8000/', 'http://[::1]:8000'],
  ['my-computer', 'http://my-computer:7718'],
  ['my-computer.tail1234.ts.net', 'https://my-computer.tail1234.ts.net'],
  ['my-computer.tail1234.ts.net:7718', 'http://my-computer.tail1234.ts.net:7718'],
  ['http://127.0.0.1:7718', 'http://127.0.0.1:7718'],
  ['http://[fd7a:115c:a1e0::1]:7718', 'http://[fd7a:115c:a1e0::1]:7718'],
  ['https://skydocked.example.com', 'https://skydocked.example.com'],
])('reads %s', (typed, url) => {
  expect(parseAddress(typed)).toEqual({ ok: true, url });
});

test.each([
  ['', /Type the address/],
  ['http://', /not a web address/],
  ['ftp://my-computer', /must start with/],
  ['http://me:secret@my-computer:7718', /user name and password/],
  ['http://100.101.102.103:7718/v1/health', /after the port/],
  ['http://skydocked.example.com', /unencrypted/],
  ['192.168.1.20', /unencrypted/],
  ['100.128.0.1', /unencrypted/],
  ['http://evil-ts.net', /unencrypted/],
])('refuses %s', (typed, problem) => {
  expect(parseAddress(typed)).toEqual({ ok: false, problem: expect.stringMatching(problem) });
});

test('bare relay names keep the explicit port with or without trailing slashes', () => {
  for (const host of ['cafe', 'my-computer', 'localhost', '[::1]', '100.64.0.1']) {
    for (const port of [7718, 8000, 65535]) {
      const url = `http://${host}:${port}`;
      for (const end of ['', '/', '//']) {
        expect(parseAddress(` ${host}:${port}${end} `)).toEqual({ ok: true, url });
      }
    }
  }
});

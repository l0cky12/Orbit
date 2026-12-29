import assert from 'node:assert/strict';
import test from 'node:test';
import { manifestOf, outdated } from '../publish-nightly.mjs';

test('describes the installer in the format of the website', () => {
  assert.deepEqual(manifestOf('Skydocked Nightly_0.2.0-nightly.20261231.42_x64-setup.exe', Buffer.from('MZ'), [], new Date(0)), {
    schemaVersion: 1,
    generatedAt: '1970-01-01T00:00:00.000Z',
    releases: [{
      version: '0.2.0-nightly.20261231.42',
      date: '2026-12-31',
      sections: [],
      files: [{ kind: 'windows', name: 'Skydocked-Nightly_0.2.0-nightly.20261231.42_x64-setup.exe', size: 2, sha256: '9b8db510ef42b8ed54a3712636fda55a4f8cfcd5493e20b74ab00cd4f3979f2d' }],
    }],
  });
});

test('refuses the installer of the normal app', () => {
  assert.throws(() => manifestOf('Skydocked_0.2.0_x64-setup.exe', Buffer.from('MZ')), /not the installer of a nightly/);
});

test('lists and keeps the new installer and the one before it', () => {
  const built = (day) => `Skydocked Nightly_0.2.0-nightly.202612${day}.1_x64-setup.exe`;
  const stored = (day) => built(day).replaceAll(' ', '-');
  const publish = (day, before) => manifestOf(built(day), Buffer.from(day), before?.releases);
  const names = ({ releases }) => releases.map(({ files: [{ name }] }) => name);

  const last = publish('31', publish('30', publish('29')));
  assert.deepEqual(names(last), [stored('31'), stored('30')]);
  assert.deepEqual(names(publish('31', last)), names(last));
  assert.deepEqual(outdated([stored('29'), stored('30'), stored('31'), 'nightly.json'], last), [stored('29')]);
});

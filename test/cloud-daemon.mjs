import { FakeClouds } from './fake-clouds.ts';

globalThis.fetch = new FakeClouds().fetch;

await import('../dist/main.js');

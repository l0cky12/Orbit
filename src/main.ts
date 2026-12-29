#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { enableCompileCache } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startWindowsStorage } from './windows-storage.js';

// The Windows app brings its code compiled, next to this file.
const compiled = fileURLToPath(new URL('compiled', import.meta.url));
if (existsSync(compiled)) enableCompileCache({ directory: compiled, portable: true });
// It starts while the rest loads.
if (process.platform === 'win32') startWindowsStorage();
await import('./run.js');

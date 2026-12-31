import { findCliTool } from '../../dist/providers.js';

// The same packages that Skydocked installs on a computer, so that a Home gets a Codex version that agentd accepts.
console.log(['claude-cli', 'codex-cli', 'grok-cli'].map((kind) => findCliTool(kind).package).join(' '));

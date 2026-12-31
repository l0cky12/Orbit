import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Stands in for Claude Code 2.1.358. Its status command says `loggedIn` until a request finds out that the sign-in expired. Then it empties the sign-in. */
const args = process.argv.slice(2);
const folder = process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME, '.claude');
const saved = join(folder, 'sign-in');
const state = existsSync(saved) ? readFileSync(saved, 'utf8') : 'none';
const print = (value) => process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);

if (args[0] === '--version') print('2.1.358 (Claude Code)');
else if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = state === 'accepted' || state === 'expired';
  print({ loggedIn });
  process.exitCode = loggedIn ? 0 : 1;
} else if (args[0] === 'auth') {
  print("If the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?state=stub\nPaste code here if prompted > ");
  process.stdin.once('data', (code) => {
    if (String(code).trim() !== 'good-code') process.exit(1);
    mkdirSync(folder, { recursive: true });
    writeFileSync(saved, 'accepted');
    process.exit(0);
  });
} else if (args.includes('stream-json')) {
  if (state === 'expired') writeFileSync(saved, 'emptied');
  process.stdin.resume();
} else {
  if (state === 'expired') writeFileSync(saved, 'emptied');
  const answer = { text: "On it. You'll have two directions this afternoon.", tool_calls: [] };
  const refusal = state === 'none' ? { api_error: 'no_credential', result: 'Not logged in · Please run /login' } : { result: 'Failed to authenticate: OAuth session expired and could not be refreshed' };
  const isAccepted = state === 'accepted';
  print({ type: 'result', is_error: !isAccepted, ...(isAccepted ? { result: answer.text, structured_output: answer } : refusal), stop_reason: 'end_turn', usage: { output_tokens: 7 }, modelUsage: { 'claude-stub': {} } });
  process.exitCode = isAccepted ? 0 : 1;
}

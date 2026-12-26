import type { Source, TriggerEvent } from './event.js';
import type { GitHubPayloads } from './github.js';
import type { GmailPayload } from './gmail.js';

type Sample = Pick<TriggerEvent, 'type' | 'payload'>;

const GITHUB: { [Topic in keyof GitHubPayloads]: (repository: string) => (Sample & { payload: GitHubPayloads[Topic] })[] } = {
  pull_request: (repository) => [
    { type: 'pull_request.opened', payload: { repository, sender: 'ana', branch: 'fix-login', status: 'open', number: 12, title: 'Fix the login page', url: `https://github.com/${repository}/pull/12`, body: 'Sample text' } },
    { type: 'pull_request.merged', payload: { repository, sender: 'ana', branch: 'fix-login', status: 'merged', number: 12, title: 'Fix the login page', url: `https://github.com/${repository}/pull/12`, body: 'Sample text' } },
  ],
  ci_failure: (repository) => [
    { type: 'ci_failure', payload: { repository, sender: 'ana', branch: 'main', status: 'failure', number: 345, title: 'CI', url: `https://github.com/${repository}/actions/runs/1` } },
  ],
  issue: (repository) => [
    { type: 'issue.opened', payload: { repository, sender: 'bo', status: 'open', number: 13, title: 'The app does not start', url: `https://github.com/${repository}/issues/13`, body: 'Sample text' } },
  ],
  mention: (repository) => [
    { type: 'mention', payload: { repository, sender: 'bo', url: `https://github.com/${repository}/issues/13#issuecomment-1`, body: 'Sample text that names you' } },
  ],
};

const GMAIL: GmailPayload = { id: '18f1', threadId: '18f1', sender: 'ana@example.com', from: 'Ana <ana@example.com>', to: 'you@example.com', cc: '', date: 'Tue, 1 Jan 2030 10:00:00 +0000', subject: 'Invoice 42', snippet: 'Sample text', labels: ['INBOX', 'UNREAD'] };

export function samplesFor(source: Source): Sample[] {
  switch (source.kind) {
    case 'github':
      return source.topics.flatMap((topic): Sample[] => GITHUB[topic](source.repository));
    case 'gmail':
      return [{ type: 'message', payload: GMAIL }];
    case 'webhook':
      return source.signing === 'github'
        ? [{ type: 'push', payload: { ref: 'refs/heads/main', repository: { full_name: 'owner/name' }, sender: { login: 'ana' } } }]
        : [{ type: 'deploy.failed', payload: { type: 'deploy.failed', status: 'failure', branch: 'main', data: { service: 'website' } } }];
    default:
      return source satisfies never;
  }
}

export type CallKind = 'read' | 'list' | 'write' | 'command' | 'memory' | 'other';

/** Shows hidden characters as codes, because a call must not look like something else when you approve it. */
export const visible = (text: string): string =>
  text.replace(/(?!\n)[\p{Cc}\p{Cf}\u2028\u2029]/gu, (character) => character.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));

export const oneLine = (text: string): string => visible(text).replaceAll('\n', '\\n');

export function field(input: unknown, name: string): string {
  const value: unknown = typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined;
  return oneLine(Array.isArray(value) ? value.join(' ') : typeof value === 'string' ? value : '');
}

export function describeCall(tool: string, input: unknown): { title: string; icon: CallKind } {
  const path = field(input, 'path');
  switch (tool) {
    case 'read_file':
      return { title: `Read ${path}`, icon: 'read' };
    case 'list_files':
      return { title: path ? `List the files in ${path}` : 'List files', icon: 'list' };
    case 'write_file':
      return { title: `Write ${path}`, icon: 'write' };
    case 'run_command':
      return { title: `Run ${`${field(input, 'program')} ${field(input, 'args')}`.trim()}`, icon: 'command' };
    case 'draft_external_message':
      return { title: 'Draft a message', icon: 'write' };
    case 'memory_look_up':
      return { title: 'Look up where a saved fact came from', icon: 'memory' };
    case 'memory_write':
      return { title: typeof input === 'object' && input !== null && Reflect.get(input, 'share') === true ? 'Share a fact with all your Bots' : 'Remember this', icon: 'memory' };
    case 'remember':
      return { title: 'Remember this', icon: 'memory' };
    case 'list_teammates':
      return { title: 'List my teammates', icon: 'list' };
    case 'send_to_agent':
      return { title: `Message ${field(input, 'to')}`, icon: 'other' };
    case 'read_transcript':
      return { title: `Read the chat of ${field(input, 'agent')}`, icon: 'read' };
    case 'spawn_subagent':
      return { title: `Start a worker: ${field(input, 'title')}`, icon: 'other' };
    case 'check_subagent':
      return { title: 'Check a worker', icon: 'other' };
    case 'message_subagent':
      return { title: 'Message a worker', icon: 'other' };
    case 'stop_subagent':
      return { title: 'Stop a worker', icon: 'other' };
    default:
      return { title: `Use ${visible(tool)}`, icon: 'other' };
  }
}

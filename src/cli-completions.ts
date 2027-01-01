import { MEMORY_CATEGORIES } from './facts.js';

type FlagValue = 'none' | 'text' | 'file' | readonly string[];
type Command = { name: string; subcommands?: readonly string[]; flags?: Readonly<Record<string, FlagValue>> };

const SHELLS = ['bash', 'zsh', 'fish'] as const;
type Shell = (typeof SHELLS)[number];

const COMMANDS: readonly Command[] = [
  { name: 'new' },
  { name: 'send' },
  { name: 'watch' },
  { name: 'sessions' },
  { name: 'approvals' },
  { name: 'approve' },
  { name: 'deny' },
  { name: 'cron', subcommands: ['add', 'list', 'runs', 'remove'], flags: { '--timezone': 'text' } },
  { name: 'memory', subcommands: ['list', 'search', 'add', 'remove'], flags: { '--category': MEMORY_CATEGORIES, '--subject': 'text' } },
  { name: 'skill', subcommands: ['list', 'show', 'save', 'remove', 'pulled', 'refresh', 'review', 'on', 'off'] },
  { name: 'home', subcommands: ['init', 'login', 'status', 'logout', 'restore', 'sync-devices', 'revoke-sync', 'network'], flags: { '--server-retired': 'none' } },
  { name: 'doctor', flags: { '--json': 'none' } },
  { name: 'status', flags: { '--json': 'none' } },
  { name: 'logs', flags: { '--follow': 'none', '--lines': 'text', '--file': 'file' } },
  { name: 'completion', subcommands: SHELLS },
  { name: 'backup', flags: { '--json': 'none' } },
  { name: 'restore', flags: { '--dry-run': 'none', '--json': 'none' } },
];

const FLAGS = new Map(COMMANDS.flatMap(({ flags = {} }) => Object.entries(flags)));
const TOP_LEVEL = [...COMMANDS.map(({ name }) => name), '--help'].join(' ');
const words = (list: readonly string[] = []) => list.join(' ');
const flagNames = (flags: Command['flags'] = {}) => words(Object.keys(flags));
const flagsWith = (kind: 'text' | 'file') => [...FLAGS].flatMap(([flag, value]) => (value === kind ? [flag] : [])).join('|');
const listedFlags = [...FLAGS].flatMap(([flag, value]) => (typeof value === 'string' ? [] : [[flag, words(value)] as const]));
const detailed = COMMANDS.filter(({ subcommands, flags }) => subcommands ?? flags);

function bash(): string {
  const valueCases = listedFlags.map(([flag, values]) => `    ${flag}) mapfile -t COMPREPLY < <(compgen -W '${values}' -- "$cur"); return ;;`);
  const commandCases = detailed.map(
    ({ name, subcommands, flags }) => `      ${name}) options='${flagNames(flags)}'${subcommands ? `; ((COMP_CWORD == 2)) && options="${words(subcommands)} $options"` : ''} ;;`,
  );
  return `_agentctl() {
  local cur=\${COMP_WORDS[COMP_CWORD]} prev=\${COMP_WORDS[COMP_CWORD-1]} options=''
  case $prev in
    ${flagsWith('file')}) compopt -o filenames 2>/dev/null; mapfile -t COMPREPLY < <(compgen -f -- "$cur"); return ;;
${valueCases.join('\n')}
    ${flagsWith('text')}) COMPREPLY=(); return ;;
  esac
  if ((COMP_CWORD == 1)); then
    options='${TOP_LEVEL}'
  else
    case \${COMP_WORDS[1]} in
${commandCases.join('\n')}
    esac
  fi
  mapfile -t COMPREPLY < <(compgen -W "$options" -- "$cur")
}
complete -F _agentctl agentctl
`;
}

function zsh(): string {
  const valueCases = listedFlags.map(([flag, values]) => `    ${flag}) compadd -- ${values}; return ;;`);
  const commandCases = detailed.map(
    ({ name, subcommands, flags }) => `      ${name}) options=(${flagNames(flags)})${subcommands ? `; ((CURRENT == 3)) && options+=(${words(subcommands)})` : ''} ;;`,
  );
  return `#compdef agentctl
_agentctl() {
  local -a options
  case $words[CURRENT-1] in
    ${flagsWith('file')}) _files; return ;;
${valueCases.join('\n')}
    ${flagsWith('text')}) return 1 ;;
  esac
  if ((CURRENT == 2)); then
    options=(${TOP_LEVEL})
  else
    case $words[2] in
${commandCases.join('\n')}
    esac
  fi
  compadd -- $options
}
if [[ $funcstack[1] == _agentctl ]]; then _agentctl "$@"; else compdef _agentctl agentctl; fi
`;
}

function fishValue(value: FlagValue): string {
  if (value === 'none') return '';
  if (value === 'text') return ' -x';
  if (value === 'file') return ' -r -F';
  return ` -x -a '${words(value)}'`;
}

function fish(): string {
  const subcommandLines = detailed.flatMap(({ name, subcommands }) =>
    subcommands ? [`complete -c agentctl -n '__fish_seen_subcommand_from ${name}; and not __fish_seen_subcommand_from ${words(subcommands)}' -a '${words(subcommands)}'`] : [],
  );
  const flagLines = detailed.flatMap(({ name, flags = {} }) =>
    Object.entries(flags).map(([flag, value]) => `complete -c agentctl -n '__fish_seen_subcommand_from ${name}' -l ${flag.slice(2)}${fishValue(value)}`),
  );
  return `complete -c agentctl -f
complete -c agentctl -s h -l help
complete -c agentctl -n __fish_use_subcommand -a '${words(COMMANDS.map(({ name }) => name))}'
${[...subcommandLines, ...flagLines].join('\n')}
`;
}

const isShell = (name: string | undefined): name is Shell => SHELLS.some((shell) => shell === name);

export function completionScript(shell: string | undefined): string {
  if (!isShell(shell)) throw new Error(`name a shell: agentctl completion <${SHELLS.join('|')}>`);
  return { bash, zsh, fish }[shell]();
}

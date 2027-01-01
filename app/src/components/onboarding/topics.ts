interface Starter {
  readonly label: string;
  readonly text: string;
}

/** Each starter needs only a conversation: no command, no connected app and no file. */
export const TOPICS: readonly { readonly id: string; readonly label: string; readonly starter: Starter }[] = [
  { id: "planning", label: "Planning", starter: { label: "Plan my day", text: "Help me plan my day. Ask me what I need to get done and when." } },
  { id: "projects", label: "Projects", starter: { label: "Organize a project", text: "Help me organize a project. Ask me about the goal, the deadline and what is already done." } },
  { id: "writing", label: "Writing", starter: { label: "Write an email", text: "Help me write an email. Ask me who it is for and what it needs to say." } },
  { id: "research", label: "Research", starter: { label: "Compare options", text: "Help me compare my options. Ask me what I am choosing between and what matters to me." } },
  { id: "coding", label: "Coding", starter: { label: "Work on some code", text: "Help me with some code. Ask me what it should do and which language I use." } },
  { id: "learning", label: "Learning", starter: { label: "Learn something new", text: "Teach me something new. Ask me what I want to learn and what I already know." } },
];

const CHECKLIST: Starter = { label: "Make a checklist", text: "Help me make a checklist. Ask me what it is for." };
const ANYTHING: Starter = { label: "What can you do?", text: "What can you help me with? Give me three examples that I can try now." };
const MOST = 4;

/** The ideas for the first message follow what the user picked in setup. */
export function startersFor(picked: readonly string[] = []): readonly Starter[] {
  const wanted = TOPICS.filter(({ id }) => picked.includes(id)).map(({ starter }) => starter).slice(0, MOST);
  const [day, project] = TOPICS;
  return [...(wanted.length || !day || !project ? wanted : [day.starter, project.starter, CHECKLIST]), ANYTHING];
}

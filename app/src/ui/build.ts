import { isNative, shell } from "../native/bridge";
import { showsSample } from "./params";

const SAMPLE_RESET = {
  label: "Sample data",
  note: "Replace everything saved on this computer",
  title: "Go back to the sample data?",
  text: "Your Bots, messages and settings on this computer are replaced. Imported copies stay. You can't undo this.",
};

const browser = {
  name: "Interactive build, milestone 2",
  about: "Every Bot, reply, file and app here is simulated.",
  simulated: true,
  voice: true,
  localVoice: false,
  allowRules: true,
  desktopSettings: false,
  openQuickChat: null as ((botId: string) => void) | null,
  notes: {
    attach: "Attachments are simulated in this prototype",
    teach: "Recording a task arrives with the desktop build",
    newWindow: "Separate windows arrive with the desktop build",
  },
  routines: {
    note: "Nothing runs on a schedule in this demo. Run now plays a simulated run.",
  },
  usage: { title: "This month", messages: "Counted from the demo conversations", modelCalls: true },
  reset: showsSample ? SAMPLE_RESET : {
    label: "Start over",
    note: "Replace everything saved on this computer",
    title: "Start over?",
    text: "Your Bots, messages and settings on this computer are replaced, and only the Chief of Staff and imported copies stay. You can't undo this.",
  },
  conversationId: (botId: string) => `orbit-demo-${botId}`,
  requestId: (itemId: string) => `demo-${itemId}`,
};

const desktop: typeof browser = {
  name: "Desktop build, milestone 3",
  about: "Conversations and routines run on agentd. Files and apps are still examples.",
  simulated: false,
  voice: false,
  localVoice: true,
  allowRules: false,
  desktopSettings: true,
  openQuickChat: (botId) => void shell.showQuickChat(botId),
  notes: {
    attach: "Attachments are not available yet",
    teach: "Recording a task is not available yet",
    newWindow: "Separate windows are not available yet",
  },
  routines: {
    note: "agentd runs routines on their schedule while it is running.",
  },
  usage: { title: "All conversations", messages: "Counted from the conversations in this window", modelCalls: false },
  reset: {
    label: "Start over",
    note: "Empty every conversation and keep only the Chief of Staff",
    title: "Start over?",
    text: "Every conversation is emptied, every routine you made here is deleted, only the Chief of Staff and imported copies stay, and your settings go back to how they first were. You can't undo this.",
  },
  conversationId: (botId) => botId,
  requestId: (itemId) => itemId,
};

export const build = isNative ? desktop : browser;

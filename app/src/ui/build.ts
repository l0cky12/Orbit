import { isNative, shell } from "../native/bridge";

const browser = {
  name: "Interactive build, milestone 2",
  about: "Every Bot, reply, file and app here is simulated.",
  simulated: true,
  voice: true,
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
  reset: {
    label: "Sample data",
    note: "Replace everything saved on this computer",
    title: "Go back to the sample data?",
    text: "Your Bots, messages and settings on this computer are replaced. Imported copies stay. You can't undo this.",
  },
  conversationId: (botId: string) => `orbit-demo-${botId}`,
  requestId: (itemId: string) => `demo-${itemId}`,
};

const desktop: typeof browser = {
  name: "Desktop build, milestone 3",
  about: "Conversations and routines run on agentd. Files, apps and computers are still examples.",
  simulated: false,
  voice: false,
  allowRules: false,
  desktopSettings: true,
  openQuickChat: (botId) => void shell.showQuickChat(botId),
  notes: {
    attach: "Attachments are not available yet",
    teach: "Recording a task is not available yet",
    newWindow: "Separate windows are not available yet",
  },
  routines: {
    note: "agentd runs routines on their schedule while it is running. Write the time like \"Weekdays at 9:00 AM\" or \"Every 2 hours\".",
  },
  usage: { title: "All conversations", messages: "Counted from the conversations in this window", modelCalls: false },
  reset: {
    label: "Start over",
    note: "Empty every conversation and restore the first Bots",
    title: "Start over?",
    text: "Every conversation is emptied, every routine you made here is deleted, and your Bots and settings go back to how they first were. Imported copies stay. You can't undo this.",
  },
  conversationId: (botId) => botId,
  requestId: (itemId) => itemId,
};

export const build = isNative ? desktop : browser;

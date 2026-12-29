import type { SlackEventType, SlackFilter, SlackMatch, SlackMode, SlackOverview, SlackTrigger, SlackWorkspace } from "../../../core/slack/types";

export const EVENT_LABELS: Readonly<Record<SlackEventType, string>> = { message: "Messages", app_mention: "Mentions of the app", reaction_added: "Reactions" };
export const MODE_LABELS: Readonly<Record<SlackMode, string>> = { socket: "Socket Mode", events: "Events API" };
const PLACES = { anywhere: "", channels: "in channels", dms: "in direct messages" } as const;
const MATCHES: Readonly<Record<SlackMatch["state"], string>> = { started: "Started a run", waiting: "Waiting to run", dropped: "Not run" };

/** The names that the health badge of the other connectors already has a color for. */
export const HEALTH: Readonly<Record<SlackWorkspace["state"], { readonly health: string; readonly label: string }>> = {
  connected: { health: "connected", label: "Connected" },
  connecting: { health: "connecting", label: "Connecting" },
  waiting: { health: "needs_sign_in", label: "Waiting for Slack" },
  problem: { health: "error", label: "Error" },
};

export const readTerms = (text: string) => text.split(/[,\n]/).map((term) => term.trim()).filter(Boolean);

export function filterText({ events, where, channels, senders, keywords, bots }: SlackFilter): string {
  const parts = [
    events.map((event) => EVENT_LABELS[event]).join(", "),
    channels.length > 0 ? `in ${channels.join(", ")}` : PLACES[where],
    senders.length > 0 && `from ${senders.join(", ")}`,
    keywords.length > 0 && `with ${keywords.map((keyword) => `"${keyword}"`).join(" or ")}`,
    bots && "also of bots",
  ];
  return parts.filter(Boolean).join(" ");
}

export function lastMatch({ recent }: SlackTrigger, timeOf: (at: string) => string): string {
  const [last] = recent;
  return last ? `${MATCHES[last.state]} at ${timeOf(last.at)}, from ${last.sender} in ${last.place}` : "No event has matched yet";
}

export const SLACK_DESCRIPTION = "Read, search and post messages, and start routines when something happens";

export function summaryOf({ workspaces }: SlackOverview): string {
  const trouble = workspaces.find(({ state }) => state === "problem");
  if (trouble) return `${trouble.name}: ${trouble.problem}`;
  return workspaces.map(({ name }) => name).join(", ") || SLACK_DESCRIPTION;
}

const SCOPES = [
  "app_mentions:read", "channels:history", "channels:read", "chat:write", "groups:history", "groups:read",
  "im:history", "im:read", "im:write", "mpim:history", "mpim:read", "reactions:read", "users:read",
];
const MANIFEST = {
  display_information: { name: "Skydocked" },
  features: { app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false }, bot_user: { display_name: "Skydocked", always_online: true } },
  oauth_config: { scopes: { bot: SCOPES } },
  settings: {
    event_subscriptions: { bot_events: ["app_mention", "message.channels", "message.groups", "message.im", "message.mpim", "reaction_added"] },
    socket_mode_enabled: true,
  },
};
/** Opens the page of Slack that creates an app, with every permission and event already filled in. */
export const NEW_APP_URL = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(MANIFEST))}`;

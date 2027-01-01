// Only the main composer's direct submit calls this. A match starts at once, without a confirmation,
// so a message that merely resembles a request must stay chat.
const BROWSERS = ["Helium", "Chrome", "Edge", "Firefox"] as const;
const PROGRAMS = ["Notepad", "Calculator", "Paint"] as const;
export type Browser = (typeof BROWSERS)[number];
export type Program = (typeof PROGRAMS)[number];

/** No name means the default browser. */
export interface Page { name?: Browser; url: string }

export type DesktopRoute =
  | { kind: "chat" }
  | { kind: "open"; page: Page }
  /** A browser without a url keeps the tab that is showing. No program and no browser means the whole desktop. */
  | { kind: "desktop" | "driver"; program?: Program; browser?: Partial<Page> };

const BLANK = "about:blank";
const SITES: Record<string, string> = {
  "google calendar": "calendar.google.com", "google classroom": "classroom.google.com", "google docs": "docs.google.com",
  "google drive": "drive.google.com", "google maps": "maps.google.com", amazon: "www.amazon.com", chatgpt: "chatgpt.com",
  facebook: "www.facebook.com", github: "github.com", gmail: "mail.google.com", google: "www.google.com", instagram: "www.instagram.com",
  linkedin: "www.linkedin.com", netflix: "www.netflix.com", reddit: "www.reddit.com", tiktok: "www.tiktok.com", twitch: "www.twitch.tv",
  twitter: "x.com", wikipedia: "www.wikipedia.org", x: "x.com", youtube: "www.youtube.com",
};
// A bare host needs a common ending, so that "open notes.md" stays a file.
const ENDINGS = "com|org|net|edu|gov|io|ai|dev|app|co|us|uk|ca|tv|gg|me|info";

const site = String.raw`(?<site>https?://\S+|localhost(?::\d+)?(?:/\S*)?|(?:[a-z0-9-]+\.)+(?:${ENDINGS})(?::\d+)?(?:/\S*)?|${Object.keys(SITES).join("|")})`;
const browser = String.raw`(?:(?:my|the|a|an) )?(?:(?:default|web|internet|main|normal|regular|new|google|microsoft) )*(?:browser|(?<name>${BROWSERS.join("|")}))(?: browser)?(?: window)?`;
const tab = "(?:a |another |the )?(?:new |fresh |separate )?tab";
const open = "(?:(?:open|launch|start|load)(?: up)?|(?:fire|pull|bring|boot) up)";
const go = "(?:go(?: over)? to|goto|visit|navigate to|head(?: over)? to|take me to|get me to)";
const where = String.raw`(?: (?:(?:in|on|with|using|via|through|inside) )?(?:${tab}|${browser}))`;
const line = (pattern: string) => new RegExp(`^${pattern}$`, "i");

const openBrowser = line(`(?:${open}|use|go to) ${browser}`);
const openTab = line(`(?:open(?: up)?|make|create|start) ${tab}(?: (?:in|on|with|using) ${browser})?`);
// JavaScript forbids one group name twice in a pattern, so the browser after a site is read separately.
const openSite = line(`(?<verb>${open}|${go}) (?:the )?${site}(?: (?:website|site|page|home ?page))?(?<where>${where.replace("?<name>", "?:")}*)`);
const bareSite = line(`(?:to )?${site}`);
const siteThen = new RegExp(`^(?<verb>${open}|${go}) (?:the )?${site} (?:to|so|where)\\b`, "i");
const namedIn = new RegExp(String.raw`\b(${BROWSERS.join("|")})\b`, "i");

const address = /^(?:(?:hey|hi|ok|okay|please|just|also|now|then|go ahead and|(?:can|could|would|will) you|i (?:want|need) you to|i(?:'d| would) like you to)[, ]+|go (?:to )?(?=(?:open|launch|start|visit|navigate)\b))/i;
const thanks = /[, ]+(?:please|thanks|thank you|for me|now|real quick)$/i;
const viaComputerUse = /^(?:use|using|via|with) (?:the |my |your )?(?:computer use|computer|desktop(?: control)?)(?: to|,) /i;
const explicit = /^(?:use|using|through|via|with) (?:the |my |your )?(?:computer use|desktop|computer|mouse(?: and keyboard)?|keyboard|gui|graphical interface)(?=$|[,:]| (?:to|and)\b)/i;
const action = /^(?:open|start|launch|fire up|switch to|focus|activate|bring|pull up|show|go to|navigate to|visit|use|in|on|click|double.click|type|press|enter|write|paste|search|find|look up|do (?:it|that)|repeat that)\b/i;
const method = /\b(?:gui[- ]only|in my browser|(?:through|via|using|on|with|from) (?:the |my |your )?(?:gui|desktop|computer use|screen|mouse|keyboard|graphical interface))(?=$|[,.;:!?]| (?:and|then|to|only|instead|please)\b)/i;
const guiOnly = /\b(?:gui|graphical interface|mouse only)\b/i;
const staysPut = /\b(?:switch to|focus|activate|to the front|(?:existing|current|active|this) (?:tab|page|window))\b/i;
const startsFresh = /\b(?:open|launch|fire up|start|search|look up|find|go to|visit|navigate|browse|new tab)\b/i;
// Work that can follow "open x.com and". "Open Netflix and Chill meme ideas" has none.
const doing = /^(?:go|scroll|like|post|reply|log|sign|play|watch|check|see|make|create|add|send|message|follow|unfollow|download|upload|fill|submit|select|choose|pick|change|set|delete|remove|copy|look|compare|book|order|buy|draft|sort|filter|tap|hit|close|refresh|expand|get|save|turn|mute|pause|subscribe|move|wait|try|start|repost|bookmark|clear|edit)\b/i;
const APPS = "text editor|file manager|spotify|discord|slack|(?:microsoft )?(?:teams|word|excel|powerpoint|outlook|onenote)|steam|zoom|(?:windows |file )explorer|notion|obsidian|obs(?: studio)?|vlc|photoshop|blender|(?:vs|visual studio) code|visual studio|snipping tool|photos|itunes|whatsapp|telegram|signal";
const opensApp = new RegExp(String.raw`^(?:(?:${open}|switch to|focus|activate|bring up|pull up) (?:the |my |a )?(?:${APPS})(?: app| application| window)?|(?:open(?: up)?|launch|switch to|activate|bring up|pull up) (?:the |my )?(?!(?:the|my|our|your|an?|new|this|that|app|application|window)\b)(?:[\w.+-]+ ){1,3}(?:app|application|window))(?=$|[,.;!?]| (?:and|then|to)\b)`, "i");
const pressesKey = /^press (?:the )?(?:enter|return|escape|esc|tab|space(?:bar)?|backspace|delete|f\d{1,2}|(?:ctrl|control|alt|shift|win(?:dows)?)\b.*|(?:[\w-]+ ){1,4}(?:button|key))(?=$|[,.;!?]| (?:and|then|on|in|to)\b)/i;
const clicks = /^(?:[Dd]ouble.|[Rr]ight.)?[Cc]lick (?:(?:on|the|that|this|my)\b|[A-Z"“])/;
const reading = /^(?:tell me|summari[sz]e|read|explain|what|give me|list|find out|let me know)\b/i;

function untilStable(text: string, change: (text: string) => string) {
  for (let next = change(text); next !== text; next = change(text)) text = next;
  return text;
}

const plain = (text: string) => untilStable(text.trim(), part => part.replace(address, "").replace(thanks, "").trim());

/** Dictation writes "x dot com". */
const written = (text: string) => text.trim().replaceAll("’", "'").replace(/\bwww dot /gi, "www.")
  .replace(new RegExp(String.raw`\b([a-z0-9-]+(?:\.[a-z0-9-]+)*) dot (${ENDINGS})\b`, "gi"), "$1.$2");

export function desktopGoal(text: string) {
  return text.trim().replace(/^\$cua-driver(?:\s+|$)/i, "").trim();
}

function urlOf(name: string) {
  const known = SITES[name.toLowerCase()];
  const text = known ? `https://${known}` : /^https?:/i.test(name) ? name : `${name.startsWith("localhost") ? "http" : "https"}://${name}`;
  try { return new URL(text).href; } catch { return undefined; }
}

function browserNamed(text: string | undefined): Browser | undefined {
  const found = text && namedIn.exec(text)?.[1]?.toLowerCase();
  return BROWSERS.find(name => name.toLowerCase() === found);
}

/** Separates "open this page" from the work that has to happen on it. */
function pagePart(goal: string): { url?: string | undefined; name?: Browser | undefined; usesBrowser: boolean; onlyVisits: boolean; rest: string[] } {
  const rest: string[] = [];
  let url: string | undefined;
  let name: Browser | undefined;
  let usesBrowser = false;
  let onlyVisits = true;
  let leads = false;
  for (const part of goal.split(/\s*(?:[,;]|[.!?]+(?=\s|$)|\b(?:and then|and|then)\b)\s*/i).map(plain).filter(Boolean)) {
    const opened = openBrowser.exec(part) ?? openTab.exec(part);
    const visited = opened ? null : openSite.exec(part) ?? siteThen.exec(part);
    const next = visited?.groups?.site ?? (url && !rest.length ? bareSite.exec(part)?.groups?.site : undefined);
    const found = next && !url ? urlOf(next) : undefined;
    if ((opened || found) && !rest.length) leads = true;
    if (opened) {
      usesBrowser = true;
      name ??= browserNamed(part);
    } else if (found) {
      url = found;
      if (visited?.groups?.where) {
        usesBrowser = true;
        name ??= browserNamed(visited.groups.where);
      }
      if (new RegExp(`^${open}$`, "i").test(visited?.groups?.verb ?? "")) onlyVisits = false;
      if (visited && !openSite.test(part)) rest.push(part);
    } else rest.push(part);
  }
  // "Write code to open x.com" mentions a page without asking for it.
  return leads ? { url, name, usesBrowser, onlyVisits, rest } : { usesBrowser: false, onlyVisits, rest };
}

export function desktopTarget(text: string): Browser | Program | undefined {
  // Prefer the app being opened to names in a search term or text to type.
  const subject = plain(desktopGoal(text)).replace(/^bring up /i, "bring ").split(/\b(?:and then|and|then)\b|[.;]/i)[0]?.trim() ?? "";
  return [...BROWSERS, ...PROGRAMS].find(name => new RegExp(String.raw`\b(?:open(?: up)?|start|launch|fire up|focus|activate|bring|switch to|in|into|using|with|on|use|via|pull up) (?:the |my |a |an )?(?:blank |other |new |existing )*${name}(?=$|[,!?]| (?:app|browser|window|tab|instead|to|for (?:this|that|it))\b)`, "i").test(subject));
}

const isBrowser = (name: string | undefined): name is Browser => (BROWSERS as readonly string[]).includes(name ?? "");

export function desktopRoute(text: string): DesktopRoute {
  if (text.length > 2000) return { kind: "chat" };
  const normalized = written(text).replace(/ +/g, " ")
    .replace(/^(can|could|would) (?:ya|u) /i, "$1 you ")
    .replace(/^(please )?opne /i, "$1open ");
  const request = normalized.includes("://") ? normalized : normalized.replace(/[!?.,]+$/, "");
  const isDriver = /^\$cua-driver\s/i.test(request);
  const goal = plain(desktopGoal(request));
  if (!goal || /[\r\n]|^(?:["'“‘>]|how\b|why\b|what\b|explain\b|describe\b|tell me\b|never\b|don't\b|do not\b|avoid\b|use the [\w-]+ skill:)|\x60/i.test(goal)) return { kind: "chat" };
  if (/\b(?:if|unless|until|after i|after you|once i|once you|ask me|with my (?:permission|approval|confirmation)|not yet|wait|never mind|cancel that|hold off|don't actually|do not actually)\b/i.test(goal)
    || /(?:^|[,;:—–] |\s- )(?:how|what|why|which|where|when|who|explain|translate|describe|summari[sz]e|is (?:this|that|it)|does)\b/i.test(goal)
    || /\b(?:translate|paraphrase|rewrite) (?:this|that|the phrase)\b/i.test(goal)) return { kind: "chat" };
  // Asking about an instruction is never consent to execute it.
  if (/^(?:write|generate|create|give me|draft|show me)\b.*\b(?:code|script|tutorial|example|instructions?|guide|prompt|essay|article|poem|story)\b/i.test(goal)
    || /\b(?:is|as) (?:an? |the )?(?:example|title|quote|phrase|metaphor|sentence)\b/i.test(goal)
    || /\b(?:do not|don't|never|without) (?:open|launch|click|type|press|use)\b/i.test(goal)) return { kind: "chat" };
  const task = plain(goal.replace(viaComputerUse, ""));
  const page = pagePart(task);
  const isPage = page.url !== undefined || page.usesBrowser;
  if (!isDriver && isPage && page.rest.length === 0) {
    return { kind: "open", page: { ...(page.name && { name: page.name }), url: page.url ?? BLANK } };
  }

  const target = desktopTarget(task) ?? (/^(?:open(?: up)?|launch|switch to|start) (?:my |a |the )?text editor\b/i.test(task) ? "Notepad" : undefined);
  const named = page.name ?? (isBrowser(target) ? target : undefined);
  const program = PROGRAMS.find(name => name === target);
  const usesBrowser = !program && (isPage || named !== undefined || /\b(?:my|the|default|web) browser\b/i.test(task));
  const url = page.url ?? (startsFresh.test(task) ? BLANK : undefined);
  const wanted = {
    ...(program && { program }),
    ...(usesBrowser && { browser: { ...(named && { name: named }), ...(url && !guiOnly.test(goal) && !staysPut.test(goal) && { url }) } }),
  };
  if (isDriver) return { kind: "driver", ...wanted };
  const desktop: DesktopRoute = { kind: "desktop", ...wanted };
  if (explicit.test(goal) || /^(?:go back|switch) to (?:the |my )?previous window\b/i.test(goal)) return desktop;
  // Reading a public page needs no window, unless the user asked to see it.
  if (page.url && page.onlyVisits && !page.usesBrowser && !method.test(goal) && page.rest.every(part => reading.test(part))) return { kind: "chat" };
  if (isPage) return page.rest.some(part => action.test(part) || doing.test(part) || reading.test(part)) ? desktop : { kind: "chat" };
  if (!action.test(goal) || /^(?:find|show|look up|search)\b.*\b(?:how to|how (?:can|do) i|example:|means? to)\b/i.test(goal)) return { kind: "chat" };
  if (target || method.test(goal)) return desktop;
  return opensApp.test(goal) || pressesKey.test(goal) || clicks.test(goal) ? desktop : { kind: "chat" };
}

/** Only direct user drafts can supply context. Never replay assistant text or web content. */
export function continuation(text: string) {
  const goal = plain(written(text).replace(/[.!?]+$/, ""));
  if (/^(?:use computer use to )?do (?:it|that)(?: again| for me)?(?: on my computer)?$/i.test(goal)) return "repeat";
  if (/^(?:go back|scroll (?:up|down)|click (?:the )?(?:first|second|third|next|last) one|type that into (?:the |my )?editor|add (?:another|a) line(?: .*)?)$/i.test(goal)) return "continue";
  return null;
}

/** Focus requests must not start a second copy of an app. */
export function linuxLaunch(text: string) {
  const task = plain(written(text).replace(/[.!?]+$/, "")).replace(viaComputerUse, "");
  const app = /^(?:open(?: up)?|launch|start|bring up) (?:the |my |a )?(calculator|text editor|file manager|files app|discord|spotify)(?: app)?(?=$|[,;.]| (?:and|then|to)\b)/i.exec(task)?.[1]?.toLowerCase();
  switch (app) {
    case "calculator": return "Calculator";
    case "text editor": return "Editor";
    case "discord": return "Discord";
    case "files app":
    case "file manager": return "Files";
    case "spotify": return "Spotify";
    default: return undefined;
  }
}

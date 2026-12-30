// Only the main composer's direct submit calls this. A match can offer consent, never grant it.
const apps = ["Helium", "Notepad", "Calculator", "Paint", "Firefox", "Chrome", "Edge"] as const;
const address = /^(?:(?:hey|hi)[, ]+)?(?:(?:can|could|would|will) you |i (?:want|need) you to |i(?:'d| would) like you to )?(?:please )?/i;
const explicit = /^(?:use|using|through|via|with) (?:the |my |your )?(?:computer use|desktop|computer|mouse|keyboard|gui|graphical interface)\b/i;
const action = /^(?:open|start|launch|fire up|switch to|focus|activate|bring|pull up|show|go to|navigate to|use|in|on|click|double.click|type|press|enter|write|paste|search|find|look up|do (?:it|that)|repeat that)\b/i;
const opening = /^(?:open(?: up)?|launch|fire up|switch to|activate|focus|bring(?: up)?|pull up|start) (?:the |my |a |an )?(?:blank |other |new |existing )*/i;
const method = /\b(?:gui[- ]only|in my browser|(?:through|via|using|on|with|from) (?:the |my |your )?(?:gui|desktop|computer use|screen|mouse|keyboard|graphical interface))\b/i;

export function desktopGoal(text: string) {
  return text.trim().replace(/^\$cua-driver(?:\s+|$)/i, "").trim();
}

export function desktopTarget(text: string) {
  const goal = desktopGoal(text).replace(address, "").replace(/^bring up /i, "bring ");
  // Prefer the app being opened to names in a search term or text to type.
  const subject = goal.split(/\b(?:and then|and|then)\b|[.;]/i)[0] ?? "";
  return apps.find(name => new RegExp(String.raw`\b(?:open(?: up)?|start|launch|fire up|focus|activate|bring|switch to|in|into|using|with|on|use|via|pull up) (?:the |my |a |an )?(?:blank |other |new |existing )*${name}\b`, "i").test(subject));
}

export function routeIntent(text: string): "desktop" | "driver" | "chat" {
  const request = text.trim().replaceAll("’", "'");
  const goal = desktopGoal(request).replace(address, "");
  if (!goal || /[\r\n]|^(?:["'“‘>]|how\b|why\b|what\b|explain\b|describe\b|tell me\b|never\b|don't\b|do not\b|avoid\b|use the [\w-]+ skill:)|\x60/i.test(goal)) return "chat";
  if (/^\$cua-driver\s/i.test(request)) return "driver";
  if (explicit.test(goal)) return "desktop";
  if (!action.test(goal) || /^(?:find|show|look up|search)\b.*\b(?:how to|how (?:can|do) i|example:|means? to)\b/i.test(goal)) return "chat";
  if (desktopTarget(goal) || method.test(goal)) return "desktop";
  if (/^open (?:a |an |the )?(?:[\w-]+ ){0,2}(?:pull request|issue|ticket|pr|repository|merge request)\b/i.test(goal)) return "chat";
  if (/^(?:click|double.click|press|switch to|focus|activate|launch|fire up)\b/i.test(goal)) return "desktop";
  // Unknown names may be existing windows. Never turn their text into an executable.
  const noun = goal.replace(opening, "");
  if (noun !== goal && !/^(?:pull request|issue|ticket|file|attached|attachment|link|url|page|site|website|https?:|email|message|document|folder|project|repo|meeting|chat|calendar|inbox|settings|task|routine|pr|search|gmail|youtube)\b/i.test(noun)
    && (/^[A-Z][a-zA-Z0-9+-]*(?:[,.!? ]|$)/.test(noun) || /\b(?:app|application|window|browser)\b/i.test(noun))) return "desktop";
  return "chat";
}

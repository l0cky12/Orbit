export interface ReportDetails {
  readonly version?: string;
  readonly node?: string;
  readonly platform?: "linux" | "darwin" | "win32";
  readonly arch?: "x64" | "arm64" | "arm" | "ia32";
  readonly daemon?: "running" | "stopped" | "unknown";
  readonly config?: "readable" | "missing" | "invalid";
  readonly sandbox?: boolean;
  readonly errors?: number;
}

export interface BugReport {
  readonly id: string;
  readonly description: string;
  readonly diagnostics?: ReportDetails;
}

export type Submission =
  | { status: "sent"; number: number }
  | { status: "invalid" | "sensitive" | "throttled" | "uncertain" | "unavailable" | "offline" };

export type IssueState = "open" | "closed" | "unknown";

const BIDI = new Set([0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
const isHidden = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0;
  return (code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f) || BIDI.has(code);
};

export const hasHiddenCharacters = (text: string): boolean => Array.from(text).some(isHidden);

const PRIVATE_TEXT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/,
  /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(?:sk|rk|xai|glpat|pypi)[-_][A-Za-z0-9_-]{16,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[\w-]{30,}/,
  /\bya29\.[\w-]{10,}/,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/,
  /\b[0-9a-f]{64}\b/i,
  /:\/\/[^\s/@:]+:[^\s/@]+@/,
  /\bauthorization\s*:\s*(?:basic|bearer|token)\s+\S+/i,
  /\b(?:cookie|set-cookie)\s*:\s*[^;\s=]+=/i,
  /\b[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[\w.-]*["']?\s*(?:=|:\s*["'])\s*["']?[^\s"',;]{6,}/i,
];

function hasCredentialValue(text: string): boolean {
  const values = /\b(?:bearer\s+|[\w.-]*(?:authorization|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[\w.-]*\s*:\s*)([^\s"',;]{6,})/gi;
  for (const [, raw] of text.matchAll(values)) {
    const value = raw!.replace(/[.!?]+$/, "");
    if (value.length >= 16 || /[^a-z]/i.test(value) || /[a-z][A-Z]/.test(value)) return true;
  }
  for (const [, encoded] of text.matchAll(/\bbasic\s+([a-z0-9+/]{6,}={0,2})/gi)) {
    try {
      if (atob(encoded!).includes(":")) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function isOpaqueToken(word: string): boolean {
  const token = word.replace(/^["'`([{<]+|["'`)\]}>.,;:]+$/g, "");
  return (
    token.length >= 32 &&
    /^[A-Za-z0-9+/=_-]+$/.test(token) &&
    !/^[/.~]/.test(token) &&
    token.split("/").length <= 3 &&
    /[a-z]/.test(token) &&
    /[A-Z]/.test(token) &&
    /\d/.test(token)
  );
}

export const looksPrivate = (text: string): boolean => PRIVATE_TEXT.some((pattern) => pattern.test(text)) || hasCredentialValue(text) || text.split(/\s+/).some(isOpaqueToken);

export function describeDetails(details: ReportDetails) {
  return [
    details.version && `Skydocked ${details.version}`,
    [details.platform, details.arch].filter(Boolean).join(" "),
    details.node && `Node.js ${details.node}`,
    details.daemon && `Daemon ${details.daemon}`,
    details.config && `Config ${details.config}`,
    details.sandbox !== undefined && `Sandbox ${details.sandbox ? "available" : "unavailable"}`,
    details.errors !== undefined && `Recent errors: ${details.errors}`,
  ].filter(Boolean).join(" · ");
}

/** The words of the user come first, because they say where to look in the log. */
export const reportFile = (description: string, log: string): string =>
  `Skydocked problem report\n\nWhat went wrong\n${description.trim() || "(not described)"}\n\n${log}`;

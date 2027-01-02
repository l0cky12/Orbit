export interface ReportDetails {
  readonly version?: string | undefined;
  readonly package?: "appimage" | "arch" | "deb" | "windows" | "other" | undefined;
  readonly platform?: "linux" | "darwin" | "win32" | undefined;
  /** The name and version of the operating system. */
  readonly system?: string | undefined;
  readonly desktop?: string | undefined;
  readonly session?: "wayland" | "x11" | undefined;
  readonly home?: boolean | undefined;
  /** The kind of the default model service, such as `claude-cli`. It is `built-in` when the settings name none. */
  readonly provider?: string | undefined;
  readonly daemon?: "running" | "stopped" | "unknown" | undefined;
  readonly config?: "readable" | "missing" | "invalid" | undefined;
  readonly sandbox?: "works" | "fails" | undefined;
}

export interface BugReport {
  readonly id: string;
  readonly description: string;
  readonly steps?: string;
  readonly email?: string;
  readonly log?: string;
  readonly diagnostics?: ReportDetails;
}

export type Submission =
  | { status: "sent"; number: number }
  | { status: "invalid" | "sensitive" | "throttled" | "uncertain" | "unavailable" | "offline" };

export type Progress = "received" | "accepted" | "fixed" | "closed" | "unknown";

/** Skydocked sends at most this much of the log, which is about 2,000 lines. */
export const LONGEST_LOG = 256 * 1024;

/** The number of a stable or a nightly build, such as `0.2.2-nightly.20261231.115`. @public infra/report-service reads it. */
export const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-nightly\.\d{8}\.\d{1,6})?$/;
/** The name of a system or a desktop. It has no character that Markdown reads. @public infra/report-service reads it. */
export const PLAIN_NAME = /^[\p{L}\p{N} .,:;()/+-]{1,80}$/u;
export const PROVIDER = /^[a-z-]{1,40}$/;

export const isEmail = (text: string): boolean => text.length <= 254 && /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/.test(text);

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

const PACKAGES = { appimage: "AppImage", arch: "Arch package", deb: ".deb package", windows: "Windows installer", other: "other package" };
const SESSIONS = { wayland: "Wayland", x11: "X11" };

/** One line for each fact. The preview in the app and the issue both use them, so the user reads what the maintainers read. */
export function describeDetails(details: ReportDetails): string[] {
  const { version, system, platform, desktop, session, home, provider, daemon, config, sandbox } = details;
  const local = (value: string | undefined) => value ?? "not available";
  const screen = [desktop, session && SESSIONS[session]].filter(Boolean).join(", ");
  return [
    `Skydocked: ${version ?? "unknown version"}${details.package ? `, ${PACKAGES[details.package]}` : ""}`,
    `System: ${system ?? platform ?? "unknown"}`,
    ...(screen ? [`Desktop: ${screen}`] : []),
    ...(home === undefined ? [] : [`Uses Skydocked Home: ${home ? "yes" : "no"}`]),
    `Default model service: ${local(provider)}`,
    `Service: ${local(daemon)}`,
    `Settings: ${local(config)}`,
    `Sandbox: ${local(sandbox)}`,
  ];
}

/** Keeps the facts at the top of a log and its newest lines. */
export function trimLog(log: string, limit = LONGEST_LOG): string {
  const size = (text: string) => new TextEncoder().encode(text).length;
  if (size(log) <= limit) return log;
  const head = /^[\s\S]*?^Log.*\n/m.exec(log)?.[0] ?? "";
  const note = "(older lines left out)\n";
  let room = limit - size(head + note);
  const lines = log.slice(head.length).split("\n");
  let from = lines.length;
  while (from > 0 && (room -= size(lines[from - 1]!) + 1) >= 0) from--;
  return head + note + lines.slice(from).join("\n");
}

/** The whole report as text. The words of the user come first, because they say where to look in the log. */
export const reportText = ({ description, steps, email, log, diagnostics }: BugReport): string =>
  [
    "Skydocked problem report",
    `What went wrong\n${description || "(not described yet)"}`,
    steps && `Steps\n${steps}`,
    email && `Reply to\n${email}`,
    diagnostics && `Facts\n${describeDetails(diagnostics).join("\n")}`,
    log?.trimEnd(),
  ].filter(Boolean).join("\n\n") + "\n";

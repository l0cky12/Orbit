import type { ReportDetails } from "../../core/bug-report";
import { troubleOf, type AgentdState } from "../../native/bridge";

type Json = Readonly<Record<string, unknown>>;

interface LogEntry {
  readonly time: string | null;
  readonly level: string | null;
  readonly message: string;
  readonly error: string | null;
}

interface Report {
  readonly os: { readonly platform: string | null; readonly name: string; readonly kernel: string; readonly arch: string };
  readonly skydockedVersion: string | null;
  readonly nodeVersion: string;
  readonly bwrap: { readonly available: boolean; readonly version: string | null };
  readonly daemon: {
    readonly state: "running" | "stopped" | "unknown";
    readonly home: string;
    readonly workspace: string | null;
    readonly config: "readable" | "missing" | "invalid";
    readonly provider: string | null;
  };
  readonly log: readonly LogEntry[];
  readonly hasLog: boolean;
}

export type Diagnostics = { readonly ok: true; readonly report: Report } | { readonly ok: false; readonly problem: string };

type Health = "running" | "starting" | "unreachable" | "stopped" | "unknown";

interface Fact {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
}

interface ComputerView {
  readonly health: Health;
  readonly headline: string;
  readonly detail: string | null;
  readonly groups: readonly { readonly title: string; readonly facts: readonly Fact[] }[];
  readonly problem: string | null;
}

const UNREADABLE = "agentd gave a report that Skydocked cannot read";

const asObject = (value: unknown): Json | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null);
const asText = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const pick = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => options.find((option) => option === value) ?? fallback;

function parseReport(raw: string): Report {
  const report = asObject(JSON.parse(raw));
  const os = asObject(report?.os);
  const daemon = asObject(report?.daemon);
  const kernel = asText(os?.kernel);
  const home = asText(daemon?.home);
  if (!report || !os || !daemon || !kernel || !home) throw new Error(UNREADABLE);
  const bwrap = asObject(report.bwrap);
  const entries: unknown = asObject(report.log)?.entries;
  return {
    os: { platform: asText(os.platform), name: asText(os.name) ?? asText(os.platform) ?? "Unknown", kernel, arch: asText(os.arch) ?? "Unknown" },
    skydockedVersion: asText(report.skydockedVersion ?? report.orbitVersion),
    nodeVersion: asText(report.nodeVersion) ?? "Unknown",
    bwrap: { available: bwrap?.available === true, version: asText(bwrap?.version) },
    daemon: {
      state: pick(daemon.state, ["running", "stopped"], "unknown"),
      home,
      workspace: asText(daemon.workspace),
      config: pick(daemon.config, ["readable", "missing"], "invalid"),
      provider: asText(daemon.provider),
    },
    hasLog: Array.isArray(entries),
    log: (Array.isArray(entries) ? entries : []).flatMap((entry: unknown) => {
      const line = asObject(entry);
      const message = asText(line?.message);
      return message ? [{ time: asText(line?.time), level: asText(line?.level), message, error: asText(line?.error) ?? asText(line?.reason) }] : [];
    }),
  };
}

/** Diagnostics come redacted from agentd, so every value shown here has already had its secrets taken out. */
export async function readDiagnostics(collect: () => Promise<string>): Promise<Diagnostics> {
  try {
    return { ok: true, report: parseReport(await collect()) };
  } catch (error) {
    return { ok: false, problem: error instanceof SyntaxError ? UNREADABLE : troubleOf(error) };
  }
}

const numericVersion = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export function publicDetails(version: string, diagnostics: Diagnostics): ReportDetails {
  const app = numericVersion.test(version) ? { version } : {};
  if (!diagnostics.ok) return app;
  const { nodeVersion, os, daemon, bwrap, log, hasLog } = diagnostics.report;
  const node = nodeVersion.replace(/^v/, "");
  const { platform, arch } = os;
  return {
    ...app,
    ...(numericVersion.test(node) && { node }),
    ...((platform === "linux" || platform === "darwin" || platform === "win32") && { platform }),
    ...((arch === "x64" || arch === "arm64" || arch === "arm" || arch === "ia32") && { arch }),
    daemon: daemon.state,
    config: daemon.config,
    sandbox: bwrap.available,
    ...(hasLog && { errors: log.slice(-100).filter((entry) => entry.level === "error" || entry.error).length }),
  };
}

/** The desktop cannot reach agentd. Whether agentd still holds its lock tells a hung daemon from a stopped one. */
const UNAVAILABLE: Readonly<Record<Report["daemon"]["state"], Health>> = { running: "unreachable", stopped: "stopped", unknown: "unknown" };

function healthOf(agentd: AgentdState | null, daemon: Report["daemon"]["state"] | null): Health {
  switch (agentd?.state) {
    case "connected":
      return "running";
    case "connecting":
      return "starting";
    case "unavailable":
      return UNAVAILABLE[daemon ?? "unknown"];
    case undefined:
      return daemon ?? "unknown";
  }
}

const HEALTH: Readonly<Record<Health, { readonly headline: string; readonly uptime: boolean; readonly trouble: boolean }>> = {
  running: { headline: "agentd is running", uptime: true, trouble: false },
  starting: { headline: "agentd is starting", uptime: false, trouble: false },
  unreachable: { headline: "agentd is running, but Skydocked cannot reach it", uptime: true, trouble: true },
  stopped: { headline: "agentd is stopped", uptime: false, trouble: true },
  unknown: { headline: "Skydocked cannot tell whether agentd is running", uptime: false, trouble: false },
};

/** The desktop app starts its log afresh each time it starts agentd, and agentd writes this line first. */
function startedAt(log: readonly LogEntry[]): Date | null {
  const start = log.findLastIndex(({ message }) => message === "daemon started");
  if (start === -1 || log.slice(start).some(({ message }) => message === "daemon stopped")) return null;
  const time = new Date(log[start]?.time ?? "");
  return Number.isNaN(time.getTime()) ? null : time;
}

function formatUptime(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${rest} min`;
  return minutes > 0 ? `${rest} min` : "Less than a minute";
}

/** A crash leaves lines without a level: the error, its stack, and the Node.js version. Only the error says what went wrong. */
const isTrouble = ({ level, message }: LogEntry) => level === "error" || (level === null && /^(?:agentd: |[\w.]*Error\b[^:]*:)/.test(message));

function lastProblem(log: readonly LogEntry[]): string | null {
  const entry = log.findLast(isTrouble);
  return entry ? [entry.message, entry.error].filter(Boolean).join(": ") : null;
}

function uptime(report: Report, now: Date): Fact {
  const since = startedAt(report.log);
  return since
    ? { label: "Uptime", value: formatUptime(now.getTime() - since.getTime()), note: `Since ${since.toLocaleString()}` }
    : { label: "Uptime", value: "Unknown", note: "The start of agentd is not in its recent log" };
}

function settings({ config, workspace, provider }: Report["daemon"]): Fact[] {
  if (config === "invalid") {
    const unreadable = { value: "Unknown", note: "config.json cannot be read" };
    return [{ label: "Workspace", ...unreadable }, { label: "Provider", ...unreadable }];
  }
  return [
    workspace ? { label: "Workspace", value: workspace } : { label: "Workspace", value: "Unknown", note: "This agentd does not report it" },
    provider ? { label: "Provider", value: provider } : { label: "Provider", value: "Not set", note: "agentd uses its built-in default" },
  ];
}

function groupsOf(report: Report, health: Health, now: Date): ComputerView["groups"] {
  const { os, bwrap, daemon } = report;
  return [
    {
      title: "This computer",
      facts: [
        { label: "System", value: os.name },
        { label: "Kernel", value: os.kernel },
        { label: "Architecture", value: os.arch },
      ],
    },
    {
      title: "Skydocked",
      facts: [
        { label: "Skydocked version", value: report.skydockedVersion ?? "Unknown" },
        { label: "Node.js", value: report.nodeVersion },
      ],
    },
    {
      title: "agentd",
      facts: [
        ...(HEALTH[health].uptime ? [uptime(report, now)] : []),
        { label: "Home", value: daemon.home },
        ...settings(daemon),
        os.platform === "win32"
          ? { label: "Sandbox", value: bwrap.available ? "Windows AppContainer" : "Not found", ...(!bwrap.available && { note: "agentd cannot run commands without it. Reinstall Skydocked" }) }
          : bwrap.available
          ? { label: "Sandbox", value: `bubblewrap ${bwrap.version ?? ""}`.trim() }
          : { label: "Sandbox", value: "Not found", note: "agentd cannot run commands without bubblewrap" },
      ],
    },
  ];
}

export function describeComputer(agentd: AgentdState | null, diagnostics: Diagnostics, now: Date): ComputerView {
  const report = diagnostics.ok ? diagnostics.report : null;
  const health = healthOf(agentd, report?.daemon.state ?? null);
  return {
    health,
    headline: HEALTH[health].headline,
    detail: report && HEALTH[health].trouble ? lastProblem(report.log) : null,
    groups: report ? groupsOf(report, health, now) : [],
    problem: diagnostics.ok ? null : `Diagnostics could not be collected: ${diagnostics.problem}`,
  };
}

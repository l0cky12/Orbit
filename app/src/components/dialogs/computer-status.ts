import { troubleOf, type AgentdState } from "../../native/bridge";

type Json = Readonly<Record<string, unknown>>;

interface LogEntry {
  readonly time: string | null;
  readonly level: string | null;
  readonly message: string;
  readonly error: string | null;
}

interface Report {
  readonly os: { readonly name: string; readonly kernel: string; readonly arch: string };
  readonly orbitVersion: string | null;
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

const UNREADABLE = "agentd gave a report that Orbit cannot read";

const record = (value: unknown): Json | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => options.find((option) => option === value) ?? fallback;

function parseReport(raw: string): Report {
  const report = record(JSON.parse(raw));
  const os = record(report?.os);
  const daemon = record(report?.daemon);
  const kernel = text(os?.kernel);
  const home = text(daemon?.home);
  if (!report || !os || !daemon || !kernel || !home) throw new Error(UNREADABLE);
  const bwrap = record(report.bwrap);
  const entries: unknown = record(report.log)?.entries;
  return {
    os: { name: text(os.name) ?? text(os.platform) ?? "Unknown", kernel, arch: text(os.arch) ?? "Unknown" },
    orbitVersion: text(report.orbitVersion),
    nodeVersion: text(report.nodeVersion) ?? "Unknown",
    bwrap: { available: bwrap?.available === true, version: text(bwrap?.version) },
    daemon: {
      state: oneOf(daemon.state, ["running", "stopped"], "unknown"),
      home,
      workspace: text(daemon.workspace),
      config: oneOf(daemon.config, ["readable", "missing"], "invalid"),
      provider: text(daemon.provider),
    },
    log: (Array.isArray(entries) ? entries : []).flatMap((entry: unknown) => {
      const line = record(entry);
      const message = text(line?.message);
      return message ? [{ time: text(line?.time), level: text(line?.level), message, error: text(line?.error) ?? text(line?.reason) }] : [];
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

function healthOf(agentd: AgentdState | null, daemon: Report["daemon"]["state"] | null): Health {
  switch (agentd?.state) {
    case "connected":
      return "running";
    case "connecting":
      return "starting";
    case "unavailable":
      return daemon === "running" ? "unreachable" : "stopped";
    case undefined:
      return daemon ?? "unknown";
  }
}

const HEADLINE: Readonly<Record<Health, string>> = {
  running: "agentd is running",
  starting: "agentd is starting",
  unreachable: "agentd is running, but Orbit cannot reach it",
  stopped: "agentd is stopped",
  unknown: "Orbit cannot tell whether agentd is running",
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

function lastProblem(log: readonly LogEntry[]): string | null {
  const entry = log.findLast(({ level }) => level !== "info");
  return entry ? [entry.message, entry.error].filter(Boolean).join(": ") : null;
}

function uptime(report: Report, now: Date): Fact {
  const since = startedAt(report.log);
  return since
    ? { label: "Uptime", value: formatUptime(now.getTime() - since.getTime()), note: `Since ${since.toLocaleString()}` }
    : { label: "Uptime", value: "Unknown", note: "The start of agentd is not in its recent log" };
}

function provider({ config, provider }: Report["daemon"]): Fact {
  if (config === "invalid") return { label: "Provider", value: "Unknown", note: "config.json cannot be read" };
  if (provider) return { label: "Provider", value: provider };
  return { label: "Provider", value: "Not set", note: "agentd uses its built-in default" };
}

function groupsOf(report: Report, health: Health, now: Date): ComputerView["groups"] {
  const { os, bwrap, daemon } = report;
  const running = health === "running" || health === "unreachable";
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
      title: "Orbit",
      facts: [
        { label: "Orbit version", value: report.orbitVersion ?? "Unknown" },
        { label: "Node.js", value: report.nodeVersion },
      ],
    },
    {
      title: "agentd",
      facts: [
        ...(running ? [uptime(report, now)] : []),
        { label: "Home", value: daemon.home },
        daemon.workspace ? { label: "Workspace", value: daemon.workspace } : { label: "Workspace", value: "Unknown", note: "This agentd does not report it" },
        provider(daemon),
        bwrap.available
          ? { label: "Sandbox", value: `bubblewrap ${bwrap.version ?? ""}`.trim() }
          : { label: "Sandbox", value: "Not found", note: "agentd cannot run commands without bubblewrap" },
      ],
    },
  ];
}

export function describeComputer(agentd: AgentdState | null, diagnostics: Diagnostics, now: Date): ComputerView {
  const report = diagnostics.ok ? diagnostics.report : null;
  const health = healthOf(agentd, report?.daemon.state ?? null);
  const stopped = health === "stopped" || health === "unreachable";
  return {
    health,
    headline: HEADLINE[health],
    detail: report && stopped ? lastProblem(report.log) : null,
    groups: report ? groupsOf(report, health, now) : [],
    problem: diagnostics.ok ? null : `Diagnostics could not be collected: ${diagnostics.problem}`,
  };
}

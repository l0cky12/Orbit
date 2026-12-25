import type { HistoryFormat, ToolRule, ToolRuleChoice } from "../../native/bridge";

export interface RulesClient {
  list(): Promise<readonly ToolRule[]>;
  set(name: string, rule: ToolRuleChoice | null): Promise<void>;
  exportHistory(format: HistoryFormat): Promise<string>;
}

export const RULE_CHOICES: readonly (readonly [ToolRuleChoice, string])[] = [
  ["allow", "Allow"],
  ["ask", "Ask"],
  ["deny", "Deny"],
];

const labelOf = (rule: ToolRuleChoice) => RULE_CHOICES.find(([value]) => value === rule)?.[1] ?? rule;

/** Picking the default clears the rule, so the tool follows its default again. */
export const ruleAfterPick = (tool: ToolRule, picked: ToolRuleChoice): ToolRuleChoice | null => (picked === tool.default ? null : picked);

export function noteOf(tool: ToolRule): string {
  const why = tool.allowRefused ?? tool.reason;
  return [tool.available ? "" : "Not connected now", `Default: ${labelOf(tool.default)}`, why].filter(Boolean).join(" · ");
}

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdRules(send: typeof fetch = (...request) => fetch(...request)): RulesClient {
  async function call(method: string, path: string, body?: unknown): Promise<Response> {
    const response = await send(path, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `agentd answered ${response.status}`);
    return response;
  }
  const at = (name: string) => `/v1/tools/${encodeURIComponent(name)}/rule`;
  return {
    list: async () => (await (await call("GET", "/v1/tools")).json()).tools,
    set: async (name, rule) => void (rule === null ? await call("DELETE", at(name)) : await call("PUT", at(name), { rule })),
    exportHistory: async (format) => (await call("GET", `/v1/approvals/history?format=${format}`)).text(),
  };
}

const tool = (name: string, defaultRule: ToolRule["default"], reason = "", allowRefused: string | null = null): ToolRule => ({
  name, description: "", available: true, default: defaultRule, reason, rule: null, allowRefused,
});

const SAMPLE_HISTORY = [
  { at: "2026-12-01T09:12:00.000Z", sessionId: "sample-1", callId: "call-1", tool: "write_file", decision: "approve", decidedBy: "user", reason: "writes a file", note: "" },
  { at: "2026-12-01T09:14:00.000Z", sessionId: "sample-1", callId: "call-2", tool: "run_command", decision: "deny", decidedBy: "rule", reason: "", note: "Not run: the user set a rule that never runs run_command." },
];

export function sampleRules(): RulesClient {
  let tools: readonly ToolRule[] = [
    tool("read_file", "allow"),
    tool("list_files", "allow"),
    tool("write_file", "ask", "writes a file"),
    tool("run_command", "ask", "runs a program"),
    tool("run_command_with_network", "ask", "runs a program with network access", "Always asks. The program can reach the internet and services on this computer, so it could send your files or secrets anywhere."),
    tool("memory_write", "ask", "adds to long-term memory, which every later session reads"),
    tool("mcp__calendar__create_event", "ask", "calls create_event on the MCP server calendar"),
  ];
  return {
    list: async () => tools,
    set: async (name, rule) => {
      const found = tools.find((each) => each.name === name);
      if (!found) throw new Error(`there is no tool named ${name}`);
      if (rule === "allow" && found.allowRefused) throw new Error(`${name} cannot be set to allow. ${found.allowRefused}`);
      tools = tools.map((each) => (each === found ? { ...each, rule } : each));
    },
    exportHistory: async (format) => {
      if (format === "json") return JSON.stringify({ entries: SAMPLE_HISTORY }, null, 2);
      const columns = Object.keys(SAMPLE_HISTORY[0] ?? {});
      return [columns.join(","), ...SAMPLE_HISTORY.map((entry) => Object.values(entry).join(","))].map((line) => `${line}\r\n`).join("");
    },
  };
}

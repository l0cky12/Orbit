import type { AppToolChange, HistoryFormat, PermissionSettings, ToolRule, ToolRuleChoice } from "../../native/bridge";

export interface RulesClient {
  getPermissions(): Promise<PermissionSettings>;
  setPermissions(permissions: PermissionSettings | AppToolChange): Promise<PermissionSettings>;
  list(sample?: { server: string; tools?: readonly Pick<ToolRule, "name" | "description" | "readOnly">[] | undefined }): Promise<readonly ToolRule[]>;
  set(name: string, rule: ToolRuleChoice | null): Promise<void>;
  exportHistory(format: HistoryFormat): Promise<string>;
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
    getPermissions: async () => (await call("GET", "/v1/permissions")).json(),
    setPermissions: async (permissions) => (await call("PUT", "/v1/permissions", permissions)).json(),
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

type DemoRules = RulesClient & { clearGrants(server: string): void };
let demo: DemoRules | undefined;
export function sharedSampleRules() {
  return demo ??= sampleRules();
}

export function sampleRules(): DemoRules {
  const defaults: PermissionSettings = {
    mode: "auto", askFirst: [], neverAsk: [], neverAllow: [], computer: "auto", groups: {},
    routeThroughComputer: false, certs: [], routeActive: false, cloud: true,
  };
  const demoStorage = typeof window === "undefined" ? undefined : window.sessionStorage;
  const settingsKey = "skydocked.demo.permissions";
  const rulesKey = "skydocked.demo.tool-rules";
  let permissions = defaults;
  let overrides: Record<string, ToolRuleChoice | null> = {};
  try {
    permissions = JSON.parse(demoStorage?.getItem(settingsKey) ?? "null") ?? defaults;
    overrides = JSON.parse(demoStorage?.getItem(rulesKey) ?? "null") ?? {};
  } catch {
    // An older demo session may have invalid data. Use the defaults.
  }
  let tools: readonly ToolRule[] = [
    tool("read_file", "allow"),
    tool("list_files", "allow"),
    tool("write_file", "ask", "writes a file"),
    tool("run_command", "ask", "runs a program"),
    tool("run_command_with_network", "ask", "runs a program with network access", "Network commands can send workspace files. Auto-review asks before a command uses a saved secret."),
    tool("memory_write", "ask", "adds to long-term memory, which every later session reads"),
    { ...tool("mcp__calendar__list_events", "ask"), readOnly: true },
    tool("mcp__calendar__create_event", "ask", "calls create_event on the MCP server calendar"),
  ].map((entry) => ({ ...entry, rule: overrides[entry.name] ?? null }));
  return {
    clearGrants(server) {
      const prefix = `mcp__${server}__`;
      for (const name of Object.keys(overrides)) {
        if (name.startsWith(prefix) && overrides[name] === "allow") delete overrides[name];
      }
      demoStorage?.setItem(rulesKey, JSON.stringify(overrides));
      tools = tools.filter(entry => !entry.name.startsWith(prefix));
    },
    getPermissions: async () => permissions,
    setPermissions: async (next) => {
      if ("actions" in next) {
        for (const { name } of next.actions) overrides[name] = next.rule;
        demoStorage?.setItem(rulesKey, JSON.stringify(overrides));
        tools = tools.map(entry => ({ ...entry, rule: overrides[entry.name] ?? null }));
        return permissions;
      }
      permissions = { ...next, routeActive: next.routeThroughComputer };
      demoStorage?.setItem(settingsKey, JSON.stringify(permissions));
      return permissions;
    },
    list: async (sample) => {
      if (!sample) return tools;
      const prefix = `mcp__${sample.server}__`;
      const entries = sample.tools ?? sampleActions(sample.server);
      const app = entries.map(entry => {
        const name = prefix + entry.name;
        return { ...tool(name, "ask"), ...entry, name, rule: overrides[name] ?? null };
      });
      tools = [...tools.filter(entry => !entry.name.startsWith(prefix)), ...app];
      return app;
    },
    set: async (name, rule) => {
      const found = tools.find((each) => each.name === name);
      if (!found) throw new Error(`there is no tool named ${name}`);
      if (rule === "allow" && found.allowRefused) throw new Error(`${name} cannot be set to allow. ${found.allowRefused}`);
      overrides[name] = rule;
      demoStorage?.setItem(rulesKey, JSON.stringify(overrides));
      tools = tools.map((each) => (each === found ? { ...each, rule } : each));
    },
    exportHistory: async (format) => {
      if (format === "json") return JSON.stringify({ entries: SAMPLE_HISTORY }, null, 2);
      const columns = Object.keys(SAMPLE_HISTORY[0] ?? {});
      return [columns.join(","), ...SAMPLE_HISTORY.map((entry) => Object.values(entry).join(","))].map((line) => `${line}\r\n`).join("");
    },
  };
}

function sampleActions(server: string) {
  const examples: Record<string, [string[], string[]]> = {
    gmail: [["search_messages", "read_message"], ["create_draft", "send_message"]],
    calendar: [["list_calendars", "list_events"], ["create_event", "update_event", "delete_event"]],
    sheets: [["find_spreadsheets", "get_spreadsheet", "read_range"], ["write_range", "append_rows", "create_spreadsheet"]],
    docs: [["find_documents", "read_document"], ["append_text", "create_document"]],
    sites: [["list_sites", "get_site"], []],
    drive: [["find_files", "get_file_metadata"], []],
    tasks: [["list_task_lists", "list_tasks"], ["create_task", "complete_task"]],
    slides: [["find_presentations", "read_presentation"], ["create_presentation", "add_text_slide"]],
    contacts: [["list_contacts", "search_contacts"], []],
    slack: [["list_channels", "read_messages", "search_messages"], ["post_message"]],
  };
  return examples[server.split("-").at(-1) ?? ""]?.flatMap((names, i) =>
    names.map(name => ({ name, description: "", readOnly: i === 0 }))) ?? [];
}

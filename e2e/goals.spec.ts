import { expect, test } from "@playwright/test";
import type { Goal, GoalActivity, GoalDetail } from "../app/src/components/goals/model";

const at = "2030-01-02T12:00:00Z";
const lastChange: GoalActivity = {
  id: "check:two", kind: "check", at, title: "Workshop roster has 19 seats",
  reference: { kind: "session", sessionId: "two", turnId: "run-two" },
};
const evidence: GoalActivity = {
  id: "page:roster:2", kind: "evidence", at, title: "Workshop roster · version 2",
  reference: { kind: "page", id: "roster", version: 2, stale: false },
};
const pending: GoalActivity = {
  id: "draft:ready", kind: "decision", at, title: "Message draft",
  reference: { kind: "draft", source: { sessionId: "two", callId: "draft-call", draftId: "ready" } },
};
const timeline: GoalActivity[] = [
  lastChange, evidence, pending,
  { id: "worker:one", kind: "handoff", at, title: "Verify two added seats", reference: { kind: "session", sessionId: "worker", turnId: null } },
  { id: "check:one", kind: "check", at, title: "Workshop roster has 17 seats", reference: { kind: "session", sessionId: "one", turnId: "run-one" } },
];

test("reopens a goal, its pinned Page and original draft while a meeting stays active", async ({ page }) => {
  await page.addInitScript(({ timeline, lastChange, evidence, pending }) => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (X11; Linux x86_64)" });
    const callbacks = new Map<number, (value: unknown) => void>();
    const stored = (): Goal | null => JSON.parse(sessionStorage.getItem("workshop-goal") ?? "null");
    type Args = { updates: { id: number }; request: { kind: string; draft?: Partial<Goal> }; pageId: string; version: number; id: string; sessionId: string; after: number; callId: string; allow: boolean };
    const approval: GoalActivity = {
      id: "approval:held:write-file", kind: "decision", title: "Tool approval", at: lastChange.at,
      reference: { kind: "approval", source: { sessionId: "held", callId: "write-file" } },
    };
    const commands: Record<string, (args: Args) => unknown> = {
      home_status: () => ({ kind: "local" }),
      load_documents: () => ({ onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
      provider_overview: () => ({ configured: { provider: "fake" }, cli: [] }),
      desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" } }),
      list_dictionary: () => [],
      follow: ({ updates }) => callbacks.get(updates.id)?.({ index: 0, message: { kind: "opening", lastSeq: 0 } }),
      multi_agent: () => ({ rooms: [], subagents: [] }),
      meeting: () => ({
        available: true, canSignIn: true, signingIn: false, hasProfile: false, error: "", history: [],
        active: {
          id: "call-1", startedAt: "2030-01-02T12:00:00Z", name: "Chief of Staff", code: "abc-defg-hij",
          status: "taking_notes", chat: "ready", useModel: false, count: 1, recent: ["Pat: We agreed to meet on Friday."], warning: "",
        },
      }),
      goal_chat_source: () => "workshop",
      goal_request: ({ request }) => {
        const goal = stored();
        if (request.kind === "list") return { goals: goal ? [goal] : [] };
        if (request.kind === "create") {
          const tracked = { ...request.draft, id: "workshop-goal", owner: "local", closedAt: null };
          sessionStorage.setItem("workshop-goal", JSON.stringify(tracked));
          return tracked;
        }
        const resolved = sessionStorage.getItem("draft-resolved") === "yes";
        const awaitingApproval = sessionStorage.getItem("approval-awaiting") === "yes";
        if (!goal) throw new Error("Missing saved goal");
        const result: GoalDetail = {
          goal, sourceTitle: "Workshop", unavailableSources: 0, schedule: null, lastChange, evidence, timeline,
          pending: awaitingApproval ? [approval] : resolved ? [] : [pending],
          suggestion: resolved ? null : { action: "Review the message draft", reason: "It is waiting for your review.", source: pending },
        };
        return result;
      },
      decision_events: ({ sessionId, after }) => {
        if (sessionId !== "held") throw new Error("Wrong approval session");
        if (after > 0) return { events: [] };
        const stamp = { turnId: "approval-turn", at: lastChange.at };
        return { events: [
          { ...stamp, seq: 1, kind: "turn_started", text: "Write the workshop notes" },
          { ...stamp, seq: 2, kind: "tool_call", tool: "write_file", input: { path: "synthetic-notes.txt" }, access: "needs_approval", callId: "write-file" },
          { ...stamp, seq: 3, kind: "waiting_approval", reason: "changes a file", callId: "write-file" },
          ...(sessionStorage.getItem("approval-awaiting") === "no" ? [{ ...stamp, seq: 4, kind: "approval_decided", callId: "write-file", decision: "deny" }] : []),
        ] };
      },
      decide_run: ({ sessionId, callId, allow }) => {
        if (sessionId !== "held" || callId !== "write-file" || allow) throw new Error("Wrong approval action");
        sessionStorage.setItem("approval-awaiting", "no");
      },
      open_page: ({ pageId, version }) => {
        if (pageId !== "roster" || version !== 2) throw new Error("Wrong Page revision");
        return { id: pageId, version, latest: 2, title: "Workshop roster", html: "<p>19 seats available.</p>", revisions: [], share: null };
      },
      draft_card: ({ id }) => {
        if (id !== "ready") throw new Error("Wrong draft");
        return { id, revision: 0, state: "pending", error: null, unconfirmed: false, sentAt: null, draft: { service: "slack", target: "#workshop", threadTs: "", body: "The workshop has 19 seats." } };
      },
    };
    Object.assign(globalThis, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (run: (value: unknown) => void) => callbacks.set(callbacks.size + 1, run).size,
        unregisterCallback() {},
        invoke: async (command: string, args: Args) => commands[command]?.(args) ?? null,
      },
    });
  }, { timeline, lastChange, evidence, pending });

  await page.goto("/");
  const checkMeeting = async () => {
    await page.getByRole("button", { name: "View meeting" }).click();
    const meeting = page.getByRole("dialog", { name: "Google Meet" });
    await expect(meeting.getByText("Pat: We agreed to meet on Friday.")).toBeVisible();
    await meeting.getByRole("button", { name: "Close", exact: true }).click();
  };
  await checkMeeting();
  await page.getByRole("button", { name: "Track goal", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Goals" });
  await dialog.getByLabel("Intended outcome").fill("Keep the workshop roster current");
  await dialog.getByLabel("Accepted next step").fill("Compare seats");
  await dialog.getByLabel("What triggers the next check?").fill("A new roster arrives");
  await dialog.getByRole("button", { name: "Track goal", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Keep the workshop roster current" })).toBeVisible();
  await page.reload();

  await page.getByRole("button", { name: "Goals", exact: true }).click();
  await dialog.getByRole("button", { name: "Keep the workshop roster current" }).click();
  await expect(dialog.getByRole("button", { name: lastChange.title, exact: true }).first()).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Verify two added seats" })).toBeVisible();
  await dialog.getByRole("button", { name: evidence.title, exact: true }).first().click();
  await expect(dialog.frameLocator("iframe").getByText("19 seats available.")).toBeVisible();
  await dialog.getByRole("button", { name: "Back to goal" }).click();
  await dialog.getByRole("button", { name: "Message draft", exact: true }).first().click();
  await expect(dialog.getByRole("textbox", { name: "To", exact: true })).toHaveValue("#workshop");

  await page.evaluate(() => sessionStorage.setItem("draft-resolved", "yes"));
  await dialog.getByRole("button", { name: "Back to goal" }).click();
  await expect(dialog.getByText("Nothing waiting for a decision.")).toBeVisible();
  await expect(dialog.locator("ol li")).toHaveCount(timeline.length);

  await page.evaluate(() => sessionStorage.setItem("approval-awaiting", "yes"));
  await dialog.getByRole("button", { name: "All goals" }).click();
  await dialog.getByRole("button", { name: "Keep the workshop roster current" }).click();
  await dialog.getByRole("button", { name: "Tool approval", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Write synthetic-notes.txt" })).toBeVisible();
  await dialog.getByRole("button", { name: "Deny", exact: true }).click();
  await dialog.getByRole("button", { name: "Back to goal" }).click();
  await expect(dialog.getByText("Nothing waiting for a decision.")).toBeVisible();

  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).click();
  // Both buttons are visible during the rail transition.
  const decisionInbox = page.getByRole("button", { name: "Decision inbox", exact: true });
  await expect(decisionInbox).toHaveCount(1);
  await expect.poll(async () => {
    const scroll = await page.locator("#sidebar .sidebar-scroll").boundingBox();
    const inbox = await decisionInbox.boundingBox();
    return scroll !== null && inbox !== null && scroll.y + scroll.height <= inbox.y;
  }).toBe(true);
  await checkMeeting();
});

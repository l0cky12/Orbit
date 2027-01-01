import { expect, test } from "@playwright/test";
import { openSettingsPage } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    let serial = 0;
    const load = <Element,>(key: string, fallback: Element): Element => JSON.parse(localStorage.getItem(key) ?? JSON.stringify(fallback));
    const checkQueue = (botId?: string) => {
      const owner = localStorage.getItem("fixture-owner");
      if (owner && (!botId || owner === botId) && load("fixture-queue", { messages: [] }).messages.length) {
        throw { kind: "queued", message: owner };
      }
    };
    let emitChat: ((events: object[]) => void) | undefined;
    const answers = {
      send_message: ({ text, turnId }: { text: string; turnId: string }) => {
        localStorage.setItem("turn-" + text, turnId);
        emitChat?.([{ kind: "turn_started", text, turnId }]);
        if (text === "Weather") emitChat?.([
          { kind: "assistant_message", turnId, content: [{ type: "text", text: "Sunny today" }] },
          { kind: "turn_ended", turnId, status: "completed", reason: "" },
        ]);
      },
      stop_turn: ({ turnId }: { turnId: string }) => {
        localStorage.setItem("stopped", turnId);
        emitChat?.([{ kind: "turn_ended", turnId, status: "cancelled", reason: "" }]);
      },
      home_status: () => ({ kind: "local" }),
      load_documents: () => load("fixture-documents", { onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
      save_document: ({ key, text }: { key: string; text: string }) => {
        localStorage.setItem("fixture-documents", JSON.stringify({ ...answers.load_documents(), [key]: text }));
      },
      desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" }, trayShown: true, notifications: null, hyprland: null, openAtLogin: false }),
      follow: ({ updates }: { updates: { id: number } }) => {
        const emit = callbacks.get(updates.id);
        let index = 2, seq = 3;
        emitChat = events => emit?.({ index: index++, message: { kind: "events", events: events.map(event => ({
          ...event, seq: ++seq, at: "2026-01-01T00:00:01.000Z",
        })) } });
        emit?.({ index: 0, message: { kind: "opening", lastSeq: 3 } });
        emit?.({ index: 1, message: { kind: "events", events: [
          { kind: "turn_started", turnId: "blocked", text: "Write the file" },
          { kind: "tool_call", turnId: "blocked", callId: "write", tool: "write_file", input: { path: "test.txt", content: "test" }, access: "needs_approval" },
          { kind: "waiting_approval", turnId: "blocked", callId: "write", reason: "writes a file" },
        ].map((event, index) => ({ ...event, seq: index + 1, at: "2026-01-01T00:00:00.000Z" })) } });
      },
      connector_overview: () => ({ connectors: [] }),
      forget_bot: ({ botId }: { botId: string }) => checkQueue(botId),
      reset_conversations: async () => {
        if (localStorage.getItem("fixture-hold-reset")) {
          await new Promise<void>((resolve) => window.addEventListener("finish-reset", () => resolve(), { once: true }));
        }
        checkQueue();
      },
      chat_follow_ups: ({ botId, action }: { botId: string; action: { kind: string; id?: string; text?: string; revision?: string; paused?: boolean } }) => {
        const owner = localStorage.getItem("fixture-owner");
        if (owner && owner !== botId) return null;
        const queue = load("fixture-queue", { sessionId: "chat-one", paused: false, messages: [] as { id: string; text: string }[] });
        if (action.kind === "read") return queue;
        if (action.kind === "enqueue") {
          const ids = load("fixture-ids", [] as string[]);
          ids.push(action.id!);
          localStorage.setItem("fixture-ids", JSON.stringify(ids));
          if (!queue.messages.some(({ id }) => id === action.id)) queue.messages.push({ id: action.id!, text: action.text! });
          localStorage.setItem("fixture-queue", JSON.stringify(queue));
          if (ids.length === 1) throw { kind: "unreachable", message: "The answer was lost." };
        }
        if (action.kind === "edit") {
          if (action.revision !== "reviewed") throw new Error("Missing queue revision");
          queue.messages = queue.messages.map((message) => message.id === action.id ? { ...message, text: action.text! } : message);
        }
        if (action.kind === "cancel") {
          queue.messages = queue.messages.filter(({ id }) => id !== action.id);
          if (queue.messages.length === 0) queue.paused = false;
        }
        if (action.kind === "setPaused") queue.paused = action.paused!;
        localStorage.setItem("fixture-queue", JSON.stringify(queue));
        return queue;
      },
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: (callback: (event: unknown) => void) => (callbacks.set(++serial, callback), serial),
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (command: keyof typeof answers, args: never) => answers[command]?.(args) ?? null,
      },
    });
  });
});

test("Send stays available during an approval and legacy queued messages can still be edited, paused and cancelled", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  const sendNext = page.getByRole("button", { name: "Send next", exact: true });
  await page.addInitScript(() => localStorage.setItem("fixture-queue", JSON.stringify({
    sessionId: "chat-one", paused: false, messages: [{ id: "saved", text: "A queued follow-up", revision: "reviewed" }],
  })));
  await page.goto("/");
  await draft.fill("An independent request");
  await expect(sendNext).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await draft.press("Enter");
  await expect(draft).toHaveValue("");
  await expect(draft).toBeEnabled();
  await page.getByText("1 queued message", { exact: true }).click();
  const queue = page.locator(".chat-follow-ups");
  await expect(queue.getByText("A queued follow-up")).toBeVisible();
  await expect(page.locator("#chat .msg").getByText("A queued follow-up")).toHaveCount(0);
  await queue.getByRole("button", { name: "Pause queue" }).click();
  await expect(queue.getByRole("button", { name: "Resume queue" })).toBeVisible();
  await queue.getByRole("button", { name: "Edit", exact: true }).click();
  await queue.getByRole("textbox").fill("Edited follow-up");
  await queue.getByRole("button", { name: "Save edit" }).click();
  await expect(queue.getByText("Edited follow-up", { exact: true })).toBeVisible();
  await queue.getByRole("button", { name: "Resume queue" }).click();
  await queue.getByRole("button", { name: "Pause queue" }).click();
  await expect(queue.getByRole("button", { name: "Resume queue" })).toBeVisible();
  await queue.getByRole("button", { name: "Cancel message" }).click();
  await expect(queue).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

for (const reset of [false, true]) {
  test(`${reset ? "Start over" : "Delete Bot"} keeps the original chat available until its queue is cleared`, async ({ page }) => {
    await page.goto("/");
    await page.locator("#composer-input").click();
    await page.keyboard.press("Control+n");
    const create = page.getByRole("dialog", { name: "Create new Bot" });
    await create.getByLabel("Name", { exact: true }).fill("Sam");
    await create.getByRole("button", { name: "Create", exact: true }).click();
    const sam = page.locator("#sidebar [data-bot]").filter({ hasText: "Sam" });
    const chief = page.locator('#sidebar [data-bot="chief-of-staff"]');
    await expect(sam).toHaveAttribute("aria-current", "true");
    await sam.evaluate((bot) => {
      localStorage.setItem("fixture-owner", bot.getAttribute("data-bot")!);
      localStorage.setItem("fixture-queue", JSON.stringify({
        sessionId: "chat-one", paused: true, messages: [{ id: "saved", text: "Keep this follow-up" }],
      }));
    });
    await chief.click();
    const change = async () => {
      if (reset) {
        const settings = await openSettingsPage(page, "account");
        await settings.getByRole("button", { name: "Reset", exact: true }).click();
      } else {
        await sam.click({ button: "right" });
        await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
      }
      const confirm = page.getByRole("dialog", { name: reset ? "Start over?" : "Delete Sam?" });
      await confirm.getByRole("button", { name: reset ? "Reset" : "Delete", exact: true }).click();
    };
    const problem = page.getByRole("dialog", { name: "Sam has queued messages" });
    await change();
    await problem.getByRole("button", { name: "Cancel" }).click();
    await expect(chief).toHaveAttribute("aria-current", "true");
    await page.reload();
    await expect(sam).toBeVisible();
    await change();
    await problem.getByRole("button", { name: "Open chat" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(sam).toHaveAttribute("aria-current", "true");
    const queue = page.locator(".chat-follow-ups");
    await queue.getByText("1 queued message · Paused").click();
    await expect(queue.getByText("Keep this follow-up")).toBeVisible();
    await queue.getByRole("button", { name: "Cancel message" }).click();
    await expect(queue).toHaveCount(0);
    await change();
    await expect(sam).toHaveCount(0);
    await expect(chief).toHaveAttribute("aria-current", "true");
  });
}

test("a new Bot keeps its name while Start over checks the queue", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#composer-input")).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("fixture-hold-reset", "yes");
    localStorage.setItem("fixture-owner", "chief-of-staff");
    localStorage.setItem("fixture-queue", JSON.stringify({
      sessionId: "chat-one", paused: true, messages: [{ id: "saved", text: "Keep this follow-up" }],
    }));
  });
  const settings = await openSettingsPage(page, "account");
  await settings.getByRole("button", { name: "Reset", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Start over?" });
  await confirm.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+n");
  const create = page.getByRole("dialog", { name: "Create new Bot" });
  const name = create.getByLabel("Name", { exact: true });
  await name.fill("Perry");
  await name.press("Enter");
  await expect(create.getByRole("button", { name: "Checking chats…" })).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("finish-reset")));
  const problem = page.getByRole("dialog", { name: "Chief of Staff has queued messages" });
  await problem.getByRole("button", { name: "Cancel" }).click();
  await expect(name).toHaveValue("Perry");
  await create.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator("#sidebar [data-bot]").filter({ hasText: "Perry" })).toHaveAttribute("aria-current", "true");
});

for (const width of [1280, 390]) {
  test(`approval, overlapping sends and an early reply at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const draft = page.getByRole("textbox", { name: "Message", exact: true });
    const status = page.locator("#status");
    await expect(page.getByText("Write the file", { exact: true }).first()).toBeVisible();
    await expect(status.locator(".status-label")).toHaveText("Waiting for your approval");
    for (const [text, label] of [["Find PDFs", "Grabbing PDFs…"], ["Start T3", "Starting a thread…"], ["Weather", "Starting a thread…"]] as const) {
      await draft.fill(text);
      await draft.press("Enter");
      await expect(draft).toHaveValue("");
      await expect(draft).toBeEditable();
      await expect(status.locator(".status-label")).toHaveText(label);
      await expect(status.locator(".avatar")).toHaveCount(1);
    }
    await expect(page.getByText("Sunny today", { exact: true })).toBeVisible();
    await expect(page.locator("#chat .from-bot .quote")).toHaveCount(0);
    await status.hover();
    await expect(status.locator("button")).toHaveCount(0);
    await page.getByText("Find PDFs", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Stop request" }).click();
    await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("stopped") === localStorage.getItem("turn-Find PDFs"))).toBe(true);
    await expect(status.locator(".status-label")).toHaveText("Starting a thread…");
    await page.getByText("Start T3", { exact: true }).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Stop request" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Send next" })).toHaveCount(0);
    await draft.fill("Another message");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

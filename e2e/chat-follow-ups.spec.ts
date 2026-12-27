import { expect, test } from "@playwright/test";

test("Send next keeps its draft and ID after a lost answer, and the queue can be edited, paused and cancelled", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    let serial = 0;
    const load = <Element,>(key: string, fallback: Element): Element => JSON.parse(localStorage.getItem(key) ?? JSON.stringify(fallback));
    const answers = {
      home_status: () => ({ kind: "local" }),
      load_documents: () => load("fixture-documents", { onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
      save_document: ({ key, text }: { key: string; text: string }) => {
        localStorage.setItem("fixture-documents", JSON.stringify({ ...answers.load_documents(), [key]: text }));
      },
      desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" }, trayShown: true, notifications: null, hyprland: null, openAtLogin: false }),
      follow: ({ updates }: { updates: { id: number } }) => {
        const emit = callbacks.get(updates.id);
        emit?.({ index: 0, message: { kind: "opening", lastSeq: 3 } });
        emit?.({ index: 1, message: { kind: "events", events: [
          { kind: "turn_started", turnId: "blocked", text: "Write the file" },
          { kind: "tool_call", turnId: "blocked", callId: "write", tool: "write_file", input: { path: "test.txt", content: "test" }, access: "needs_approval" },
          { kind: "waiting_approval", turnId: "blocked", callId: "write", reason: "writes a file" },
        ].map((event, index) => ({ ...event, seq: index + 1, at: "2026-01-01T00:00:00.000Z" })) } });
      },
      chat_follow_ups: ({ action }: { action: { kind: string; id?: string; text?: string; paused?: boolean } }) => {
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

  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  const sendNext = page.getByRole("button", { name: "Send next", exact: true });
  await page.goto("/");
  await draft.fill("A queued follow-up");
  await sendNext.click();
  await expect(page.getByRole("alert").getByText("The answer was lost.")).toBeVisible();
  await page.reload();
  await expect(draft).toHaveValue("A queued follow-up");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fixture-ids")!))).toHaveLength(1);
  await sendNext.click();
  await expect(draft).toHaveValue("");
  const ids = await page.evaluate(() => JSON.parse(localStorage.getItem("fixture-ids")!));
  expect(ids).toEqual([ids[0], ids[0]]);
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

import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage, sendChat } from "./helpers";

test("typing keeps the draft and selection through a live reply", async ({ page }) => {
  await openApp(page);
  const input = page.locator("#composer-input");
  await input.fill("hello world");
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 4));
  await page.evaluate(() => {
    const { Orbit } = window as Window & {
      Orbit: { state: { selected: string }; messages(): unknown[]; data: { conversations: Record<string, unknown[]> } };
    };
    Orbit.data.conversations = {
      [Orbit.state.selected]: [...Orbit.messages(), { kind: "text", id: "live", from: "bot", md: "Live reply" }],
    };
  });
  await expect(page.locator('[data-id="live"]')).toContainText("Live reply");
  await expect(input).toBeFocused();
  await page.keyboard.type("i");
  await expect(input).toHaveValue("hio world");
  await page.reload();
  await expect(input).toHaveValue("hio world");
});

test("a call stays with its bot across chats, rooms, Escape and Settings", async ({ page }) => {
  const members = ["Weather", "Research"].map((name) => ({ id: name, name, sessionId: name, status: "idle" }));
  const room = { id: "morning", title: "Morning", members, lastMessage: null, approvals: [], subagents: [] };
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [room] } }));
  await page.route("**/v1/rooms/morning", (route) => route.fulfill({ json: { room: { ...room, messages: [] } } }));
  await openApp(page, "/?demo&agentd");
  await page.getByRole("button", { name: "Start voice chat" }).click();
  const call = page.getByRole("group", { name: "Call with Marlow" });
  const mute = call.getByRole("button", { name: "Mute" });
  await mute.click();
  await page.locator('#sidebar [data-bot="quill"]').click();
  await page.keyboard.press("Escape");
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Start voice chat" })).toHaveCount(0);
  await sendChat(page, "A message for Quill");
  await expect(page.locator(".msg.from-user").filter({ hasText: "A message for Quill" })).toBeVisible();
  await page.locator('[data-room="morning"]').click();
  await page.getByRole("textbox", { name: "Message the room" }).fill("Room draft");
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  const settings = await openSettingsPage(page, "voice");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await call.getByRole("button", { name: "End voice chat" }).click();
  await expect(call).toHaveCount(0);
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Message the room" })).toHaveValue("Room draft");
  await page.locator('#sidebar [data-bot="quill"]').click();
  await expect(page.getByText("Voice chat ended")).toHaveCount(0);
  await page.locator('#sidebar [data-bot="marlow"]').click();
  await expect(page.getByText("Voice chat ended")).toHaveCount(1);
});

test("room and page layout rules follow the active pane", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  // Native room and page services are unavailable in the browser preview.
  const chat = page.locator("#chat");
  const details = page.locator("#details");
  const selected = page.locator("#sidebar .row[aria-current]");
  const transparent = "rgba(0, 0, 0, 0)";
  // Descendants of the transcript must not select the surrounding app.
  await page.locator("#messages").evaluate((el) => {
    const nested = document.createElement("div");
    nested.className = "room-pane page-panel";
    el.append(nested);
  });
  await expect(details).not.toHaveCSS("display", "none");
  await expect(chat).toBeVisible();
  await page.locator("#messages .page-panel").evaluate((el) => el.remove());
  await chat.evaluate((el) => el.classList.add("room-pane"));
  await expect(details).toHaveCSS("display", "none");
  await expect(selected).toHaveCSS("background-color", transparent);
  await chat.evaluate((el) => {
    el.classList.remove("room-pane");
    const panel = document.createElement("aside");
    panel.className = "page-panel";
    el.after(panel);
  });
  await expect(details).not.toHaveCSS("display", "none");
  await expect(selected).not.toHaveCSS("background-color", transparent);
  // Pages cover the window, with the composer floating over them.
  await expect(chat).toBeHidden();
  await expect(details).toBeHidden();
  await expect(page.locator("#composer-input")).toBeVisible();
  await expect(page.locator(".page-panel")).toHaveCSS("width", "1440px");
  await page.setViewportSize({ width: 390, height: 650 });
  await page.getByRole("button", { name: "Start voice chat" }).click();
  const end = page.getByRole("button", { name: "End voice chat" });
  const dock = await page.locator("#dock").boundingBox();
  const button = await end.boundingBox();
  expect(button!.y).toBeGreaterThan(dock!.y + dock!.height);
  await end.click();
  await page.locator(".page-panel").evaluate((el) => el.remove());
  await expect(chat).toBeVisible();
});

test("the composer hides horizontal overflow and remembers word wrap", async ({ page }) => {
  await openApp(page);
  const input = page.locator("#composer-input");
  const draft = "A long link https://example.org/" + "a".repeat(180);
  const toggleWrap = async () => {
    const settings = await openSettingsPage(page, "general");
    await settings.getByRole("switch", { name: "Word wrap" }).click();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  };

  await expect(input).toHaveCSS("overflow-x", "hidden");
  await input.fill(draft);
  await input.press("End");
  await expect.poll(() => input.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  const singleLine = await input.evaluate((el) => el.clientHeight);
  await input.press("Home");
  await expect.poll(() => input.evaluate((el) => el.scrollLeft)).toBe(0);

  await toggleWrap();
  await expect(input).toHaveValue(draft);
  await expect(input).toHaveCSS("overflow-x", "hidden");
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBeGreaterThan(singleLine);
  expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.reload();
  await expect(input).toHaveAttribute("wrap", "soft");
  await toggleWrap();
  await expect(input).toHaveValue(draft);
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBe(singleLine);
  await input.press("Control+End");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue(draft + "\n");
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBeGreaterThan(singleLine);
});

test("the list of Bots ends above the buttons of the compact desktop sidebar", async ({ page }) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const answers: Record<string, (args: { updates: { id: number } }) => unknown> = {
      home_status: () => ({ kind: "local" }),
      load_documents: () => ({ onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
      chat_reminders: () => ({ items: [] }),
      provider_overview: () => ({ configured: { provider: "fake" }, cli: [] }),
      desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" } }),
      follow: ({ updates }) => callbacks.get(updates.id)?.({ index: 0, message: { kind: "opening", lastSeq: 0 } }),
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (run: (value: unknown) => void) => callbacks.set(callbacks.size + 1, run).size,
        unregisterCallback() {},
        invoke: async (command: string, args: { updates: { id: number } }) => answers[command]?.(args) ?? null,
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).click();
  // The buttons of the full sidebar stay on the page until the transition ends.
  await expect(page.locator("#sidebar .only-full").first()).toBeHidden();
  const gap = () => page.evaluate(() => {
    const top = document.querySelector("#sidebar .rail-button")!.getBoundingClientRect().top;
    return top - document.querySelector("#sidebar .sidebar-scroll")!.getBoundingClientRect().bottom;
  });
  await expect.poll(gap).toBeGreaterThanOrEqual(0);
  expect(await gap()).toBeLessThan(24);
});

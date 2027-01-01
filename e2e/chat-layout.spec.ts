import { expect, test, type Page } from "@playwright/test";
import { openApp, openSettingsPage, sendChat } from "./helpers";

test("typing keeps the draft and selection through a live reply", async ({ page }) => {
  await openApp(page);
  const input = page.locator("#composer-input");
  const draft = "hello 🌍 world";
  for (const [start, end] of [[1, 4], [0, 0], [6, 8], [draft.length, draft.length]]) {
    await input.fill(draft);
    await input.evaluate((el: HTMLTextAreaElement, range) => el.setSelectionRange(range.start, range.end), { start, end });
    const id = `live-${start}`;
    await page.evaluate((id) => {
      const { Skydocked } = window as Window & {
        Skydocked?: { state: { selected: string }; messages(): unknown[]; data: { conversations: Record<string, unknown[]> } };
      };
      if (!Skydocked) throw new Error("Missing window.Skydocked inspector");
      Skydocked.data.conversations = {
        [Skydocked.state.selected]: [...Skydocked.messages(), { kind: "text", id, from: "bot", md: "Live reply" }],
      };
    }, id);
    await expect(page.locator(`[data-id="${id}"]`)).toContainText("Live reply");
    await expect(input).toBeFocused();
    await page.keyboard.type("i");
    const edited = draft.slice(0, start) + "i" + draft.slice(end);
    await expect(input).toHaveValue(edited);
    await page.reload();
    await expect(input).toHaveValue(edited);
  }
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

test("a new reply keeps the preceding message under the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 912 });
  await openApp(page, "/?demo&bot=marlow");
  await sendChat(page, "Hello there");
  const message = page.locator(".msg.from-user .bubble", { hasText: "Hello there" });
  const point = await message.evaluate(async (bubble) => {
    const frame = () => new Promise(requestAnimationFrame);
    const row = bubble.closest(".msg")!;
    while (!row.nextElementSibling?.matches(".from-bot")) await frame();
    const { left, top, width, height } = bubble.getBoundingClientRect();
    await frame();
    await frame();
    return { x: left + width / 2, y: top + height / 2 };
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  await expect(page.getByRole("menuitem", { name: "Send again" })).toBeVisible();
});

test("room and page layout rules follow the active pane", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  // Native room and page services are unavailable in the browser preview.
  const chat = page.locator("#chat");
  const details = page.locator("#details");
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
  await chat.evaluate((el) => {
    el.classList.remove("room-pane");
    const panel = document.createElement("aside");
    panel.className = "page-panel";
    el.after(panel);
  });
  await expect(details).not.toHaveCSS("display", "none");
  // Pages cover the window, with the composer floating over them.
  await expect(chat).toBeHidden();
  await expect(details).toBeHidden();
  await expect(page.locator("#composer-input")).toBeVisible();
  await expect(page.locator(".page-panel")).toHaveCSS("width", "1440px");
  await page.setViewportSize({ width: 390, height: 650 });
  await page.getByRole("button", { name: "Start voice chat" }).click();
  const end = page.getByRole("button", { name: "End voice chat" });
  // The call stays between the header of the page, which is 60px high, and the message field.
  const dock = await page.locator("#dock").boundingBox();
  const call = await page.getByRole("group", { name: /^Call with/ }).boundingBox();
  expect(call!.y).toBeGreaterThanOrEqual(60);
  expect(call!.y + call!.height).toBeLessThan(dock!.y);
  await end.click();
  await page.locator(".page-panel").evaluate((el) => el.remove());
  await expect(chat).toBeVisible();
});

test("the composer wraps by default and remembers the word wrap setting", async ({ page }) => {
  await openApp(page);
  const input = page.locator("#composer-input");
  const draft = "A long link https://example.org/" + "a".repeat(180);
  const toggleWrap = async () => {
    const settings = await openSettingsPage(page, "general");
    await settings.getByRole("switch", { name: "Word wrap" }).click();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  };

  await expect(input).toHaveAttribute("wrap", "soft");
  await input.fill(draft);
  expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await toggleWrap();
  await page.reload();
  await expect(input).toHaveAttribute("wrap", "off");
  await expect(input).toHaveValue(draft);
  await expect(input).toHaveCSS("overflow-x", "hidden");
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

async function openLongChat(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, "/?demo&bot=marlow");
  await page.evaluate(() => {
    const { Skydocked } = window as Window & {
      Skydocked?: { data: { conversations: Record<string, unknown[]> } };
    };
    if (!Skydocked) throw new Error("Missing window.Skydocked inspector");
    const rows = Array.from({ length: 200 }, (_, i) => ({
      kind: "text", from: "bot", id: "row" + i, md: "Report " + i,
    }));
    rows[10].md = "```js\n" + "const value = 1;\n".repeat(50) + "```";
    rows[20].md = "Review after the code";
    Skydocked.data.conversations = { sprocket: rows };
  });
  await page.locator('#sidebar [data-key="sprocket"]').first().click();
  await expect(page.locator('[data-id="row199"]')).toBeInViewport();
}

test("Find reaches a distant message below a tall code block", async ({ page }) => {
  await openLongChat(page);
  const target = page.locator('[data-id="row20"]');
  await expect(target).not.toBeInViewport();
  await page.keyboard.press("Control+f");
  await page.locator("#find-input").fill("Review after the code");
  await expect(page.locator("#find-count")).toHaveText("1/1");
  await expect(target).toBeInViewport({ ratio: 1 });
});

test("resizing a long chat follows the end until the reader scrolls up", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openLongChat(page);
  const chat = page.locator("#chat-scroll");
  const last = page.locator('[data-id="row199"]');
  const gap = () => chat.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(gap).toBeLessThan(2);

  // A taller reply and dock both change the space needed above the composer.
  await last.evaluate((el) => {
    el.style.minHeight = "220px";
    document.getElementById("dock")!.style.paddingBottom = "100px";
  });
  await expect.poll(gap).toBeLessThan(2);
  await chat.evaluate((el) => el.scrollBy({ top: -400, behavior: "instant" }));
  await expect.poll(gap).toBeGreaterThan(300);
  const before = await gap();
  await last.evaluate(async (el) => {
    el.style.minHeight = "360px";
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(await gap()).toBeGreaterThan(before + 100);
  expect(errors).toEqual([]);
});

test("a chat that moves up by itself while a card grows still follows the end", async ({ page }) => {
  await openLongChat(page);
  const chat = page.locator("#chat-scroll");
  const gap = () => chat.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(gap).toBeLessThan(2);
  // WebKit does this when a card loads during a smooth scroll.
  await page.locator('[data-id="row199"]').evaluate((el) => {
    el.style.minHeight = "360px";
    document.getElementById("chat-scroll")!.scrollBy({ top: -600, behavior: "instant" });
  });
  await expect.poll(gap).toBeLessThan(2);
});

test("a reader who scrolls up while a reply grows stays there", async ({ page }) => {
  await openLongChat(page);
  const chat = page.locator("#chat-scroll");
  const gap = () => chat.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(gap).toBeLessThan(2);
  // Every frame changes the height, so no scroll event comes without a change.
  await page.locator('[data-id="row199"]').evaluate((el) => {
    let height = 220;
    const grow = () => {
      el.style.minHeight = `${height++}px`;
      if (height < 420) requestAnimationFrame(grow);
    };
    grow();
  });
  await chat.hover();
  await page.mouse.wheel(0, -600);
  await expect.poll(() => page.locator('[data-id="row199"]').evaluate((el) => el.style.minHeight)).toBe("419px");
  expect(await gap()).toBeGreaterThan(400);
});

for (const width of [550, 1440]) {
  test(`message actions and reaction edges are clickable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?demo&bot=marlow");
    const row = page.locator(".msg.from-bot[data-kind=text]").first();
    const add = row.getByRole("button", { name: "Add reaction" });
    await row.hover();
    await add.click({ position: { x: 12, y: 4 } });
    await page.getByRole("menuitem", { name: "React 🎉" }).click();
    const reaction = row.getByRole("button", { name: "Reaction 🎉" });
    await reaction.click({ position: { x: 12, y: 20 } });
    await expect(reaction).toHaveCount(0);
    await page.mouse.move(0, 0);
    await add.focus();
    await page.keyboard.press("Tab");
    await expect(row.getByRole("button", { name: "Reply", exact: true })).toBeFocused();
    await expect(row.locator(".msg-actions")).toHaveCSS("opacity", "1");
    await page.keyboard.press("Enter");
    await expect(page.locator("#reply-bar")).toBeVisible();
  });
}

test("jumping to latest keeps the last reply above a growing draft", async ({ page }) => {
  await openLongChat(page);
  const chat = page.locator("#chat-scroll");
  const latest = page.getByRole("button", { name: "Jump to latest" });
  await chat.evaluate((el) => { el.scrollTop = 0; });
  await expect(latest).toBeVisible();
  await latest.click();
  await expect(latest).toBeHidden();
  const draft = page.locator("#composer-input");
  await draft.fill("One\nTwo\nThree\nFour\nFive");
  await expect.poll(() => chat.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  const reply = page.locator('[data-id="row199"] .bubble');
  await expect(reply).toBeInViewport({ ratio: 1 });
  const bottom = await reply.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(await draft.evaluate((el) => el.getBoundingClientRect().top));
});

test("the messages never get a focus ring, and the buttons around them keep theirs", async ({ page }, info) => {
  await openLongChat(page);
  const chat = page.locator("#chat-scroll");
  const latest = page.getByRole("button", { name: "Jump to latest" });
  await chat.evaluate((el) => { el.scrollTop = 0; });
  await expect(latest).toBeVisible();
  await page.keyboard.press("Tab");
  await latest.focus();
  await expect(latest).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(chat).toBeFocused();
  expect(await chat.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  await page.screenshot({ path: info.outputPath("focused-chat.png") });
  await expect(chat).toHaveCSS("outline-style", "none");
});

test("the message field shows its focus with a stronger border and no focus ring", async ({ page }) => {
  await openApp(page);
  const composer = page.locator("#composer");
  const field = page.locator("#composer-input");
  await field.blur();
  const resting = await composer.evaluate((el) => getComputedStyle(el).borderColor);
  await field.focus();
  await expect(composer).not.toHaveCSS("border-color", resting);
  await expect(composer).toHaveCSS("outline-style", "none");
  await expect(field).toHaveCSS("outline-style", "none");
});

test("Ctrl+F closes the details drawer and puts the focus in find", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openApp(page);
  const find = page.locator("#find-input");
  for (const query of ["one", "two"]) {
    await page.locator("#identity").click();
    await expect(page.locator("#tab-activity")).toBeFocused();
    await page.keyboard.press("Control+f");
    await expect(find).toBeFocused();
    await expect(page.locator("#chat")).toHaveJSProperty("inert", false);
    await page.keyboard.type(query);
    await expect(find).toHaveValue(query);
  }
});

import { expect, test, type Page } from "@playwright/test";
import { openApp, sendChat } from "./helpers";

const currentMatchText = (page: Page) =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get("find-current") ?? [])];
    return range?.toString() ?? "";
  });

test.describe("Skydocked search", () => {
  for (const mode of ["normal", "reduced", "frozen"]) {
    test(`Find in chat jumps across distant results and respects ${mode} motion`, async ({ page }) => {
      await openApp(page, mode === "frozen" ? "/?demo&freeze" : "/?demo");
      await page.locator("#composer-input").fill("draft\n".repeat(10));
      const scroll = page.locator("#chat-scroll");
      await page.locator("#messages").evaluate((messages) => {
        // A tall draft leaves less than two thirds of the window for chat.
        for (const gap of ["0", "220vh", "35vh"]) {
          const bubble = document.createElement("div");
          bubble.className = "bubble";
          bubble.style.marginTop = gap;
          bubble.textContent = "waypoint";
          messages.append(bubble);
        }
      });
      await page.emulateMedia({ reducedMotion: mode === "reduced" ? "reduce" : "no-preference" });
      await page.keyboard.press("Control+f");
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        const scrollBy = el.scrollBy.bind(el);
        el.scrollBy = ((options: ScrollToOptions) => {
          el.dataset.motion = options.behavior;
          return scrollBy(options);
        }) as typeof el.scrollBy;
      });
      const input = page.locator("#find-input");
      const check = async (count: string, motion: string) => {
        await expect(page.locator("#find-count")).toHaveText(count);
        await expect(scroll).toHaveAttribute("data-motion", motion);
        await expect.poll(() => page.evaluate(() => {
          const range = CSS.highlights.get("find-current")?.values().next().value;
          const box = range?.getBoundingClientRect();
          return box && box.top >= document.querySelector("#find")!.getBoundingClientRect().bottom &&
            box.bottom <= document.querySelector("#dock")!.getBoundingClientRect().top;
        })).toBe(true);
        await scroll.evaluate((el) => delete el.dataset.motion);
      };
      await input.fill("waypoint");
      await check("1/3", "instant");
      await input.press("Enter");
      await check("2/3", "instant");
      await input.press("Enter");
      await check("3/3", mode === "normal" ? "smooth" : "instant");
      await input.press("Enter");
      await check("1/3", "instant");
      await input.press("Shift+Enter");
      await check("3/3", "instant");
    });
  }

  test("Find in chat counts matches, steps through them both ways and closes", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const find = page.getByRole("search");
    const input = find.getByRole("textbox", { name: "Find in chat" });
    await expect(input).toBeFocused();

    await input.fill("windows");
    const count = page.locator("#find-count");
    await expect(count).toHaveText("1/3");
    await expect.poll(() => currentMatchText(page)).toMatch(/^windows$/i);

    await input.press("Enter");
    await expect(count).toHaveText("2/3");
    await input.press("Enter");
    await expect(count).toHaveText("3/3");
    await input.press("Enter");
    await expect(count).toHaveText("1/3");
    await input.press("Shift+Enter");
    await expect(count).toHaveText("3/3");
    await find.getByRole("button", { name: "Previous match" }).click();
    await expect(count).toHaveText("2/3");
    await find.getByRole("button", { name: "Next match" }).click();
    await expect(count).toHaveText("3/3");

    await input.fill("no such words anywhere");
    await expect(count).toHaveText("No matches");
    await expect.poll(() => currentMatchText(page)).toBe("");

    await input.press("Escape");
    await expect(find).toBeHidden();
  });

  test("Find in chat closes from its close button", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const find = page.getByRole("search");
    await find.getByRole("textbox", { name: "Find in chat" }).fill("poster");
    await expect(page.locator("#find-count")).toHaveText("1/1");
    await find.getByRole("button", { name: "Close find" }).click();
    await expect(find).toBeHidden();
    await expect.poll(() => page.evaluate(() =>
      CSS.highlights.has("find") || CSS.highlights.has("find-current"),
    )).toBe(false);

    await page.keyboard.press("Control+f");
    await find.getByRole("textbox", { name: "Find in chat" }).fill("poster");
    await expect(page.locator("#find-count")).toHaveText("1/1");
    await expect.poll(() => currentMatchText(page)).toBe("poster");
  });

  test("Find in chat includes messages added while it is open", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const input = page.getByRole("textbox", { name: "Find in chat" });
    const count = page.locator("#find-count");
    await input.fill("zinc bookmark");
    await expect(count).toHaveText("No matches");

    await sendChat(page, "A zinc bookmark would help.");
    await expect(count).toHaveText("1/1");
    await input.press("Enter");
    await expect.poll(() => currentMatchText(page)).toBe("zinc bookmark");
    await expect(page.locator(".msg.from-user", { hasText: "A zinc bookmark would help." })).toBeInViewport();
  });

  test("Find in chat updates highlights after text edits and replacement", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const input = page.getByRole("textbox", { name: "Find in chat" });
    const count = page.locator("#find-count");
    await input.fill("windows");
    await expect(count).toHaveText("1/3");

    const paragraph = page.locator(".bubble p", { hasText: "Mostly shop windows" });
    await paragraph.evaluate((element) => {
      if (!(element.firstChild instanceof Text)) throw new Error("Expected a message text node");
      element.firstChild.insertData(0, "WINDOWS. ");
    });
    await expect(count).toHaveText("1/4");
    await input.press("Enter");
    await expect(count).toHaveText("2/4");
    await expect.poll(() => currentMatchText(page)).toBe("WINDOWS");

    await paragraph.evaluate((element) => {
      const text = element.firstChild;
      if (!(text instanceof Text)) throw new Error("Expected a message text node");
      text.replaceWith(new Text(text.data));
    });
    await expect.poll(() => paragraph.evaluate((element) => {
      const range = CSS.highlights.get("find-current")?.values().next().value;
      return range?.startContainer === element.firstChild && range.toString() === "WINDOWS";
    })).toBe(true);
    await expect(count).toHaveText("2/4");
  });

  test("Find in chat ignores previews and tracks searchable containers", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await page.keyboard.press("Control+f");
    const input = page.getByRole("textbox", { name: "Find in chat" });
    const count = page.locator("#find-count");
    await input.fill("windows");
    await expect(count).toHaveText("1/3");

    const message = page.locator(".msg.from-user", { hasText: "Mostly shop windows" });
    const paragraph = message.locator("p");
    const visibility = await paragraph.evaluate(async (element) => {
      const highlights = CSS.highlights.get("find");
      const range = [...(highlights ?? [])].find(({ startContainer }) => element.contains(startContainer));
      const preview = document.createElement("a");
      preview.className = "link-card";
      preview.innerHTML = '<span class="link-card-title">Windows preview</span>';
      element.parentElement?.after(preview);
      element.classList.add("preview-ready");
      element.setAttribute("hidden", "");
      await new Promise(requestAnimationFrame);
      const hidden = range?.getClientRects().length === 0;
      element.removeAttribute("hidden");
      await new Promise(requestAnimationFrame);
      return {
        hidden,
        shown: (range?.getClientRects().length ?? 0) > 0,
        keptHighlights: CSS.highlights.get("find") === highlights,
      };
    });
    expect(visibility).toEqual({ hidden: true, shown: true, keptHighlights: true });
    await expect(count).toHaveText("1/3");

    const previewTitle = message.locator(".link-card-title");
    await previewTitle.evaluate((element) => { element.textContent = "WINDOWS preview"; });
    await expect(count).toHaveText("1/3");
    await previewTitle.evaluate((element) => element.classList.add("card-title"));
    await expect(count).toHaveText("1/4");
    await previewTitle.evaluate((element) => element.classList.remove("card-title"));
    await expect(count).toHaveText("1/3");

    await paragraph.evaluate((element) => element.parentElement?.classList.remove("bubble"));
    await expect(count).toHaveText("1/2");
    await paragraph.evaluate((element) => element.parentElement?.classList.add("bubble"));
    await expect(count).toHaveText("1/3");

    await input.press("Enter");
    await expect(count).toHaveText("2/3");
    await paragraph.evaluate((element) => {
      const bubble = element.parentElement;
      bubble?.remove();
      bubble?.classList.remove("bubble");
    });
    await expect(count).toHaveText("2/2");
    await expect.poll(() => page.evaluate(() => {
      const range = CSS.highlights.get("find-current")?.values().next().value;
      return range?.startContainer.parentElement?.closest(".option-label")?.textContent;
    })).toBe("A3 for windows");

    await page.locator('#sidebar [data-key="sprocket"]').first().click();
    await expect(input).toBeHidden();
    await expect.poll(() => page.evaluate(() =>
      CSS.highlights.has("find") || CSS.highlights.has("find-current"),
    )).toBe(false);
    await page.keyboard.press("Control+f");
    const newQuery = "yesterday's high tide after midnight";
    await input.fill(newQuery);
    await expect(count).toHaveText("1/1");
    await expect.poll(() => currentMatchText(page)).toBe(newQuery);
  });

  test("sidebar Search jumps to a message in another conversation", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Search" });
    await palette.getByRole("combobox", { name: "Search" }).fill("yesterday's high tide");
    await palette.getByRole("option", { name: /yesterday's high tide/ }).click();
    await expect(palette).toHaveCount(0);
    await expect(page.locator("#identity")).toContainText("Sprocket");
    await expect(page.locator(".msg[data-jumped]", { hasText: "yesterday's high tide after midnight" })).toBeInViewport();
  });

  test("a message search result opens its conversation scrolled to the message", async ({ page }) => {
    const target = page.locator(".msg", { hasText: "yesterday's high tide after midnight" });
    await openApp(page, "/?demo&bot=sprocket");
    await expect(target).toHaveCount(1);
    await expect(target).not.toBeInViewport();

    await openApp(page, "/?demo&bot=marlow");
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Search" });
    await palette.getByRole("combobox", { name: "Search" }).fill("yesterday's high tide");
    const result = palette.getByRole("option", { name: /yesterday's high tide/ });
    await expect(result).toHaveCount(1);
    await result.click();

    await expect(page.locator(".msg[data-jumped]", { hasText: "yesterday's high tide after midnight" })).toHaveCount(1);
    await expect(palette).toHaveCount(0);
    await expect(page.locator("#identity")).toContainText("Sprocket");
    await expect(target).toBeInViewport();
  });
});

test("global Search scans once per edit, refreshes live rows and navigates without rescanning", async ({ page }) => {
  await openApp(page, "/?demo&freeze&bot=marlow");
  const reads = await page.evaluateHandle(() => {
    const skydocked = window.Skydocked!;
    let count = 0;
    skydocked.data.conversations = { sprocket: [
      { kind: "text", id: "a", from: "bot", get md() { count++; return "**Topaz** first"; } },
      { kind: "text", id: "b", from: "user", md: "Topaz second" },
    ] };
    return () => count;
  });
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search" });
  const selected = page.locator('#palette-list [aria-selected="true"]');
  const count = () => reads.evaluate((read) => read());
  await input.fill("no such topaz");
  await expect(input).toHaveAttribute("aria-activedescendant", "");
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(input).toBeFocused();
  const before = await count();
  await input.fill("topa");
  await expect(selected).toContainText("Topaz first");
  const edited = await count();
  await input.press("ArrowUp");
  await expect(selected).toContainText("Topaz second");
  await input.press("ArrowDown");
  await expect(selected).toContainText("Topaz first");
  expect(await count()).toBe(edited);

  // Compare with a single render-driven search. StrictMode repeats calculations in development.
  await page.evaluate(() => {
    window.Skydocked!.data.library = { sprocket: [{ name: "Topaz.txt", type: "txt", group: "Files", filter: "files" }] };
  });
  await expect(page.getByRole("option").last()).toContainText("Topaz.txt");
  expect(edited - before).toBeGreaterThan(0);
  expect(edited - before).toBe(await count() - edited);

  await page.evaluate(() => {
    const skydocked = window.Skydocked!;
    skydocked.data.bots = skydocked.data.bots.map((bot) => bot.id === "sprocket" ? { ...bot, name: "Topaz Bot" } : bot);
  });
  await expect(page.getByRole("option").first()).toContainText("Topaz Bot");
  await expect(selected).toContainText("Topaz first");
  await input.press("z");
  await expect(selected).toContainText("Topaz Bot");
  await page.evaluate(() => {
    window.Skydocked!.data.conversations = { sprocket: [{ kind: "text", id: "c", from: "bot", md: "New topaz" }] };
  });
  await expect(page.getByRole("option")).toHaveCount(3);
  await input.press("ArrowDown");
  await expect(selected).toContainText("New topaz");
  await input.press("Enter");
  await expect(page.locator(".msg[data-jumped]")).toHaveAttribute("data-id", "c");
});

test("global Search keeps its local selection as skills arrive and ignores an old native answer", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const pending = new Map<string, (answer: unknown) => void>();
    let serial = 0;
    const wait = (key: string) => new Promise((resolve) => pending.set(key, resolve));
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: (callback: (event: unknown) => void) => (callbacks.set(++serial, callback), serial),
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (command: string, args: { query: string; updates: { id: number } }) => {
          if (command === "home_status") return { kind: "local" };
          if (command === "load_documents") return { onboarding_completed: JSON.stringify({ version: 1, value: true }) };
          if (command === "desktop_status") return {
            agentd: { state: "connected", url: "http://127.0.0.1" },
            shortcut: { state: "off" }, trayShown: true, notifications: null, hyprland: null, openAtLogin: false,
          };
          if (command === "list_skills") return wait("skills");
          if (command === "search_messages") return wait(args.query);
          if (command === "follow") {
            const emit = callbacks.get(args.updates.id);
            emit?.({ index: 0, message: { kind: "opening", lastSeq: 2 } });
            emit?.({ index: 1, message: { kind: "events", events: [
              { kind: "turn_started", seq: 1, turnId: "turn", text: "Quartz tide first", at: "2026-01-01T00:00:00Z" },
              { kind: "assistant_message", seq: 2, turnId: "turn", content: [{ type: "text", text: "Quartz tide second" }], at: "2026-01-01T00:00:01Z" },
            ] } });
          }
          return null;
        },
      },
      searchFixture: {
        has: (key: string) => pending.has(key),
        answer: (key: string, value: unknown) => pending.get(key)?.(value),
      },
    });
  });
  const answer = async (key: string, value: unknown) => {
    await page.waitForFunction((key) => Reflect.get(window, "searchFixture").has(key), key);
    await page.evaluate(({ key, value }) => Reflect.get(window, "searchFixture").answer(key, value), { key, value });
  };
  await page.goto("/");
  await expect(page.locator(".msg", { hasText: "Quartz tide first" })).toHaveCount(1);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search" });
  const selected = page.locator('#palette-list [aria-selected="true"]');
  await input.fill("quartz");
  await expect(selected).toContainText("Quartz tide first");
  await answer("skills", { skills: [{ slug: "quartz", name: "Quartz skill", description: "Sort notes" }], broken: [] });
  await expect(page.getByRole("option").first()).toContainText("Quartz skill");
  await expect(selected).toContainText("Quartz tide first");
  await page.waitForFunction(() => Reflect.get(window, "searchFixture").has("quartz"));

  // A keyboard choice follows the message when the native reply reorders the rows.
  const botId = await page.locator("#sidebar [data-key]").first().getAttribute("data-key");
  await input.fill("quartz tide");
  await input.press("ArrowDown");
  await expect(selected).toContainText("Quartz tide second");
  await input.press("ArrowUp");
  await answer("quartz tide", { total: 2, hits: [
    { botId, seq: 2, snippet: ["", "Quartz tide", " second"] },
    { botId, seq: 1, snippet: ["", "Quartz tide", " first"] },
  ] });
  await expect(page.getByRole("option").first()).toContainText("Quartz tide second");
  await expect(selected).toContainText("Quartz tide first");

  // Resolve the current query before the earlier one.
  await input.fill("tide");
  await answer("tide", { total: 2, hits: [
    { botId, seq: 2, snippet: ["Quartz ", "tide", " second"] },
    { botId, seq: 1, snippet: ["Quartz ", "tide", " first"] },
  ] });
  await expect(selected).toContainText("Quartz tide second");
  await answer("quartz", { total: 0, hits: [] });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(selected).toContainText("Quartz tide second");
  await input.press("Enter");
  await expect(page.locator(".msg[data-jumped]")).toContainText("Quartz tide second");
  expect(errors).toEqual([]);
});

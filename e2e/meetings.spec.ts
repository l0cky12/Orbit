import { expect, test, type Page } from "@playwright/test";
import { openApp, openSettingsPage, sendChat, tabUntil } from "./helpers";

const report = (page: Page) => page.getByRole("complementary", { name: "Meeting" });
const control = (page: Page) => page.getByRole("region", { name: "Recording" });
const messages = (page: Page) => page.getByRole("log", { name: "Conversation" });

async function openReport(page: Page, width?: number) {
  await openApp(page, "/?demo&bot=juno");
  if (width) await page.setViewportSize({ width, height: 780 });
  await page.getByRole("button", { name: /Tidepool 2\.0 launch plan/ }).click();
  await expect(report(page).getByRole("heading", { name: "Tidepool 2.0 launch plan" })).toBeVisible();
  return report(page);
}

test.describe("the report of a call", () => {
  test.use({ timezoneId: "America/Chicago", permissions: ["clipboard-read", "clipboard-write"] });

  test("opens from its card with the time, the topics and the next steps", async ({ page }) => {
    const panel = await openReport(page);
    await expect(panel.getByRole("definition")).toHaveText([/^Tue, Dec 15, 2026, 9:00.AM to 12:00.PM CST$/, "You, Tern, Kelp, Skerry", "3 hours, 5 topics"]);
    await expect(panel.getByRole("listitem").filter({ hasText: "50 min" })).toContainText("Launch date and rollout");
    await expect(panel.getByText("168 minutes of discussion, plus 12 minutes of small talk and breaks")).toBeVisible();
    await expect(panel.getByText("Decided: Tidepool 2.0 opens to everyone on March 2")).toBeVisible();
    await expect(panel.getByText("Still open: whether the old app keeps working after June")).toBeVisible();
    await expect(panel.getByText("Tern wanted February 16, but the store review takes up to 10 days")).toBeVisible();
    const steps = panel.getByRole("table", { name: "Next steps" });
    await expect(steps.getByRole("row", { name: /Send the beta build/ }).getByRole("cell")).toHaveText(["Send the beta build to the store for review", "Tern", "February 12", "The review can take 10 days"]);
    await expect(steps.getByRole("row", { name: /security test/ }).getByRole("cell")).toHaveText([/security test/, "", "end of January", /18,000/]);
    await expect(panel.getByText("Book a room for the launch party (asked by Skerry)")).toBeVisible();
    await panel.getByRole("button", { name: "Copy report" }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain("- Decided: Tidepool 2.0 opens to everyone on March 2\n  - Tern wanted February 16");
    expect(copied).toContain("- Write the notice for people who still use version 1\n  - Owner: You\n- Ask");
  });

  test("links to each section and marks the one in view", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const panel = await openReport(page);
    const contents = panel.getByRole("navigation", { name: "On this page" });
    await expect(contents.getByRole("link")).toHaveText([
      "Launch date and rollout", "November outage review", "Help assistant pilot", "Sign-in and security", "Budget and hiring", "Next steps", "What I didn’t do",
    ]);
    const marked = contents.locator('[aria-current="location"]');
    await expect(marked).toHaveText("Launch date and rollout");
    await contents.getByRole("link", { name: "Help assistant pilot" }).click();
    await expect(panel.getByRole("heading", { name: "Help assistant pilot" })).toBeFocused();
    await expect(panel.getByRole("heading", { name: "Help assistant pilot" })).toBeInViewport();
    await expect(marked).toHaveText("Help assistant pilot");
    await contents.getByRole("link", { name: "What I didn’t do" }).click();
    await expect(marked).toHaveText("What I didn’t do");
  });

  test("keeps the transcript folded and gives the focus back when it closes", async ({ page }) => {
    const panel = await openReport(page);
    const line = panel.getByRole("listitem").filter({ hasText: "Then we open to everyone on March 2" });
    await expect(line).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Close meeting" })).toBeFocused();
    await panel.getByText("Transcript", { exact: true }).click();
    await expect(line).toHaveText(/^6:00You/);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Tidepool 2\.0 launch plan/ })).toBeFocused();
  });

  for (const width of [390, 320]) {
    test(`fits a window ${width} px wide`, async ({ page }) => {
      const panel = await openReport(page, width);
      const steps = panel.getByRole("table", { name: "Next steps" });
      await expect(steps.getByRole("row", { name: /certificate renewal/ })).toContainText("Kelp");
      expect(await panel.evaluate((root) => [root, ...root.querySelectorAll("*")]
        .filter((each) => each.checkVisibility() && !each.closest("thead") && each.getBoundingClientRect().right > innerWidth + 1).map((each) => each.outerHTML.slice(0, 80)))).toEqual([]);
    });
  }
});

test("cards show a catch-up, a failed report, a local call and a deleted meeting", async ({ page }) => {
  await openApp(page, "/?demo&bot=juno");
  const chat = messages(page);
  await expect(chat.getByText("Certificates will renew by themselves.")).toBeVisible();
  await expect(chat.getByText("The report could not be written. The transcript is saved on this computer.")).toBeVisible();
  await expect(chat.getByText("The transcript stayed on this computer, so there is no report.")).toBeVisible();
  await expect(chat.getByText("This meeting is no longer on this computer.")).toBeVisible();
  await chat.getByRole("button", { name: "Open transcript" }).last().click();
  await expect(report(page).getByText("They want an answer by Thursday.")).toBeVisible();
  await expect(report(page).getByRole("button", { name: "Copy report" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await chat.getByRole("button", { name: "Try again" }).click();
  await expect(chat.getByText("Writing the report…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Harbor map review Meeting report" })).toBeVisible();
});

test("a typed request records the call without a click, and the report follows", async ({ page }) => {
  await openApp(page, "/?demo&bot=fern");
  await expect(control(page)).toHaveCount(0);
  await sendChat(page, "join the meeting https://meet.google.com/abc-defg-hij");
  const recording = control(page);
  await expect(recording.getByRole("timer", { name: "Recording time" })).toHaveText(/^0:\d\d$/);
  await expect(recording.getByText("The transcript goes to Codex for the report.")).toBeVisible();
  await page.getByRole("button", { name: /^Tally/ }).first().click();
  await expect(recording).toBeVisible();
  await page.getByRole("button", { name: /^Fern/ }).first().click();
  await page.locator("#identity").focus();
  await tabUntil(page, () => recording.getByRole("button", { name: "Mute your microphone" }).evaluate((button) => button === document.activeElement), 5);
  await page.keyboard.press("Enter");
  await expect(recording.getByRole("button", { name: "Unmute your microphone" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(recording.getByRole("button", { name: "Stop recording" })).toBeFocused();
  await page.keyboard.press("Tab");
  const local = recording.getByRole("switch", { name: "Keep on this computer" });
  await expect(local).toBeFocused();
  await page.keyboard.press("Space");
  await expect(local).toBeChecked();
  await expect(recording.getByText("The transcript stays on this computer. You get no report.")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(local).not.toBeChecked();
  await recording.getByRole("button", { name: "Stop recording" }).click();
  await expect(page.locator("#composer-input")).toBeFocused();
  await expect(messages(page).getByText("Writing the report…")).toBeVisible();
  await expect(control(page)).toHaveCount(0);
  await page.getByRole("button", { name: /Meeting report/ }).click();
  await expect(report(page).getByText("Decided: this demo shows how a report looks")).toBeVisible();
});

test("the recording control leaves room for a long Bot name, Share and the messages", async ({ page }) => {
  await openApp(page, "/?demo&bot=fern");
  await sendChat(page, "join the meeting https://meet.google.com/abc-defg-hij");
  await expect(control(page)).toBeVisible();
  await page.locator(".identity-name").evaluate((title) => { title.textContent = "M".repeat(40); });
  for (const width of [320, 390, 540, 700, 1100, 1500]) {
    await page.setViewportSize({ width, height: 780 });
    await expect.poll(() => control(page).evaluate((bar) => {
      const box = bar.getBoundingClientRect();
      const inside = [...bar.children].map((each) => each.getBoundingClientRect());
      const header = [...document.querySelectorAll("#identity, .share")].map((each) => each.getBoundingClientRect().bottom);
      const pane = document.querySelector("#chat")!.getBoundingClientRect();
      return Math.max(...header) <= box.top && box.left >= pane.left && box.right <= pane.right
        && inside.every((each) => each.left >= box.left && each.right <= box.right && each.bottom <= box.bottom)
        && inside.every((a, i) => inside.every((b, j) => i >= j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
    }), { message: `${width} px` }).toBe(true);
    await page.locator("#messages").evaluate((log) => log.parentElement!.scrollTo(0, 0));
    expect(await page.evaluate(() => document.querySelector("#messages > *")!.getBoundingClientRect().top - document.querySelector(".recording")!.getBoundingClientRect().bottom), `${width} px`).toBeGreaterThanOrEqual(0);
  }
});

const call = {
  id: "call-1", bot: "pip", title: "Offer review", startedAt: "2026-02-12T12:00:00Z", endedAt: "2026-02-12T12:20:00Z", state: "done", isLocal: false,
  provider: "Codex", isMuted: false, warning: "", notice: "", report: "none", hasWords: true,
};
const words = { content: null, lines: [], catchUps: [], old: null };

/** The same routes that agentd answers, for a browser that shows a local agentd. */
async function openAgentd(page: Page) {
  const data = {
    active: null as (typeof call & { recent: never[] }) | null, history: [call] as (typeof call)[], keepLocal: false,
    profiles: [{ id: "old-profile", bot: null as string | null }], open: { ...call, ...words } as Record<string, unknown>,
  };
  const calls: unknown[] = [];
  const { open: _, ...first } = data;
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [] } }));
  await page.route("**/v1/subagents?*", (route) => route.fulfill({ json: { subagents: [] } }));
  await page.route(/\/v1\/meetings/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/v1/meetings".length);
    const { open, ...overview } = data;
    if (request.method() === "GET") {
      if (path === "") return route.fulfill({ json: overview });
      return overview.history.some(({ id }) => `/${id}` === path) ? route.fulfill({ json: open }) : route.fulfill({ status: 404, json: { error: "No such meeting" } });
    }
    calls.push([request.method(), path, request.postDataJSON()]);
    if (path === "/settings") data.keepLocal = request.postDataJSON().keepLocal;
    if (path === "/call-1" && request.method() === "DELETE") data.history = [];
    if (path === "/profiles/old-profile") data.profiles = [];
    const { open: _open, ...next } = data;
    return route.fulfill({ json: next });
  });
  await openApp(page, "/?demo&agentd&bot=pip");
  return { data, calls, first };
}

test("Settings keeps calls local, reads and deletes past meetings and removes old Google profiles", async ({ page }) => {
  const { data, calls } = await openAgentd(page);
  data.open = { ...call, ...words, old: { summary: "We raised the offer.", transcript: "Tern: We could raise it.\nYou: <b>Then we do.</b>" } };
  const settings = await openSettingsPage(page, "meetings");
  const keep = settings.getByRole("switch", { name: "Keep every call on this computer" });
  await expect(keep).not.toBeChecked();
  await keep.click();
  await expect(keep).toBeChecked();
  await settings.getByRole("button", { name: "Remove the Google profile of Deleted Bot" }).click();
  await expect(settings.getByText("Saved Google profiles")).toHaveCount(0);
  await settings.getByRole("button", { name: "Open Offer review" }).click();
  await expect(settings).toHaveCount(0);
  const panel = report(page);
  await expect(panel.getByRole("heading", { name: "Summary" })).toBeVisible();
  await expect(panel.getByText("We raised the offer.")).toBeVisible();
  await panel.getByText("Transcript", { exact: true }).click();
  await expect(panel.getByText("<b>Then we do.</b>")).toBeVisible();
  await panel.getByRole("button", { name: "Delete meeting" }).click();
  const question = page.getByRole("dialog", { name: "Delete “Offer review”?" });
  await question.getByRole("button", { name: "Cancel" }).click();
  // It fades out before it leaves the page.
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Delete meeting" }).click();
  await question.getByRole("button", { name: "Delete meeting" }).click();
  await expect(panel).toHaveCount(0);
  await openSettingsPage(page, "meetings");
  await expect(settings.getByText("No meetings yet")).toBeVisible();
  expect(calls).toEqual([
    ["PUT", "/settings", { keepLocal: true }], ["DELETE", "/profiles/old-profile", null], ["DELETE", "/call-1", null],
  ]);
});

test("an old meeting without a summary shows only its transcript", async ({ page }) => {
  const { data } = await openAgentd(page);
  data.open = { ...call, ...words, old: { summary: null, transcript: "Tern: We could raise it." } };
  await (await openSettingsPage(page, "meetings")).getByRole("button", { name: "Open Offer review" }).click();
  await expect(report(page).getByText("Tern: We could raise it.")).toBeVisible();
  await expect(report(page)).not.toContainText(/summary|report|notes/i);
});

test("a recording can be controlled from a browser, and a refusal keeps the control", async ({ page }) => {
  const { data, calls } = await openAgentd(page);
  data.active = { ...call, endedAt: null as never, state: "recording", warning: "No sound arrives from the call.", recent: [] };
  await expect(control(page).getByText("No sound arrives from the call.")).toBeVisible();
  await control(page).getByRole("button", { name: "Mute your microphone" }).click();
  await control(page).getByRole("switch", { name: "Keep on this computer" }).click();
  await expect.poll(() => calls).toEqual([["POST", "/call-1/mute", { muted: true }], ["POST", "/call-1/local", { local: true }]]);
  await page.route("**/v1/meetings/call-1/stop", (route) => route.fulfill({ status: 409, json: { error: "The call is over already." } }));
  await control(page).getByRole("button", { name: "Stop recording" }).click();
  await expect(page.getByText("The call is over already.")).toBeVisible();
  await expect(control(page)).toBeVisible();
});

test("a report with extreme words stays inside a narrow window", async ({ page }) => {
  const { data } = await openAgentd(page);
  const long = "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen".repeat(3);
  data.open = {
    ...call, ...words, report: "ready", title: long, notice: `A gap of 4 minutes. ${long}`,
    content: {
      title: long, attendees: [long, "You"], talk: 1, rest: 0, notDone: [{ request: long, by: long, why: long }],
      topics: Array.from({ length: 12 }, (_, at) => ({ title: at % 2 ? long : "A", minutes: at === 3 ? 1 : 0, points: [{ kind: "fact", text: long, details: [long], at: 0 }] })),
      nextSteps: [{ task: long, owner: long, due: long, why: long }, { task: "Short", owner: null, due: null, why: null }],
    },
    lines: [{ id: 0, speaker: "Others", text: long, start: 3_725_000, end: 3_726_000 }],
  };
  await (await openSettingsPage(page, "meetings")).getByRole("button", { name: "Open Offer review" }).click();
  await expect(report(page).getByText("1 minute of discussion", { exact: true })).toBeVisible();
  await report(page).getByText("Transcript", { exact: true }).click();
  await expect(report(page).getByText("1:02:05")).toBeVisible();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await report(page).evaluate((root) => [...root.querySelectorAll("*")]
      .filter((each) => each.checkVisibility() && !each.closest("thead") && each.getBoundingClientRect().right > innerWidth + 1).map((each) => each.outerHTML.slice(0, 80))), `${width} px`).toEqual([]);
  }
});

async function openDesktop(page: Page, { system = "X11; Linux x86_64", path = "/", installed = ["parakeet"], notes = [] as { text: string; from: object }[] } = {}) {
  await page.addInitScript(({ userAgent, installed, call, words, notes }) => {
    Object.defineProperty(navigator, "userAgent", { value: userAgent });
    const callbacks = new Map<number, (value: unknown) => void>();
    const begun: unknown[] = [];
    const starts: ((start: object | null) => void)[] = [];
    const claims = { asked: 0, open: 0, most: 0 };
    let active: object | null = null;
    const content = { title: call.title, attendees: ["You"], topics: [], talk: 0, rest: 20, notDone: [], nextSteps: [{ task: "Raise the offer. Then call back", owner: null, due: null, why: null }] };
    const past = { ...call, bot: "chief-of-staff", report: "ready" };
    const commands = {
      home_status: () => ({ kind: "local" }),
      load_documents: () => ({ onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
      chat_reminders: ({ action }: { action: { kind: string; plan?: { source: object } } }) => {
        if (action.plan) Object.assign(window, { remindedOf: action.plan.source });
        return { items: [] };
      },
      provider_overview: () => ({ configured: { provider: "fake" }, cli: [] }),
      desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" } }),
      follow: ({ updates }: { updates: { id: number } }) => {
        const at = "2026-02-12T12:20:00Z";
        const events = notes.flatMap(({ text, from }, index) => [
          { seq: index * 2 + 1, at, kind: "turn_started", turnId: `n${index}`, text, from: { kind: "meeting", ...from } },
          { seq: index * 2 + 2, at, kind: "turn_ended", turnId: `n${index}`, status: "completed", reason: "" },
        ]);
        callbacks.get(updates.id)?.({ index: 0, message: { kind: "opening", lastSeq: events.length } });
        if (events.length) callbacks.get(updates.id)?.({ index: 1, message: { kind: "events", events } });
      },
      multi_agent: () => ({ rooms: [], subagents: [] }),
      voice_status: () => ({ engine: { state: "missing", detail: "" }, installed }),
      recordings: ({ action }: { action: { kind: string } }) => action.kind === "open" ? { ...past, ...words, content }
        : { active, history: [past], keepLocal: false, profiles: [] },
      claim_recording: async () => {
        claims.asked++;
        claims.most = Math.max(claims.most, ++claims.open);
        const start = await new Promise<object | null>((resolve) => starts.push(resolve));
        claims.open--;
        if (start && "refuse" in start) throw { kind: "unreachable", message: "agentd is still starting" };
        return { start };
      },
      begin_recording: (options: object) => {
        begun.push(options);
        active = { ...call, endedAt: null, state: "recording", recent: [] };
        return null;
      },
    };
    Object.assign(window, {
      isTauri: true, begun, claims,
      answerClaim: (start: object | null) => starts.shift()?.(start),
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (run: (value: unknown) => void) => callbacks.set(callbacks.size + 1, run).size,
        unregisterCallback() {},
        invoke: async (command: keyof typeof commands, args: never) => commands[command]?.(args) ?? null,
      },
    });
  }, { userAgent: `Mozilla/5.0 (${system})`, installed, call, words, notes });
  await page.goto(path);
  await expect(page.locator("#composer-input")).toBeVisible();
}
const claims = (page: Page) => page.evaluate(() => Reflect.get(window, "claims") as { asked: number; open: number; most: number });
const begun = (page: Page) => page.evaluate(() => Reflect.get(window, "begun") as unknown[]);
const answerClaim = (page: Page, start: object | null) => page.evaluate((start) => (Reflect.get(window, "answerClaim") as (start: object | null) => void)(start), start);

test("a long call shows the most important steps first and the rest on request", async ({ page }) => {
  const { data } = await openAgentd(page);
  const nextSteps = Array.from({ length: 41 }, (_, at) => ({ task: `Step ${at + 1}`, owner: null, due: null, why: null }));
  data.open = { ...call, ...words, report: "ready", content: { title: "Weekly review", attendees: ["You"], talk: 1, rest: 0, notDone: [], nextSteps, topics: [{ title: "Parking", minutes: 0, points: [] }, { title: "Budget", minutes: 1, points: [] }] } };
  await (await openSettingsPage(page, "meetings")).getByRole("button", { name: "Open Offer review" }).click();
  await expect(report(page).getByRole("listitem").filter({ hasText: "Parking" })).toContainText("<1 min");
  const steps = report(page).getByRole("table", { name: "Next steps" }).getByRole("row");
  await expect(steps).toHaveCount(11);
  await report(page).getByRole("button", { name: "Show 31 more" }).click();
  await expect(steps).toHaveCount(42);
  await expect(steps.nth(11)).toBeFocused();
});

test("the main window starts the recording that agentd asks for, with the speech model of this computer", async ({ page }) => {
  await openDesktop(page);
  await expect(page.getByRole("button", { name: "Add meeting" })).toHaveCount(0);
  await expect.poll(async () => (await claims(page)).open).toBe(1);
  const start = { id: "call-1", link: "https://meet.google.com/abc-defg-hij" };
  await answerClaim(page, start);
  await expect(control(page)).toBeVisible();
  expect(await begun(page)).toEqual([{ ...start, engine: { runtime: "model", id: "parakeet", language: "" }, microphones: [] }]);
  await expect.poll(async () => await claims(page)).toEqual({ asked: 2, open: 1, most: 1 });
});

test("a computer without a speech model still begins, so that agentd can say what is missing", async ({ page }) => {
  await openDesktop(page, { installed: [] });
  await expect.poll(async () => (await claims(page)).open).toBe(1);
  await answerClaim(page, { id: "call-1", link: null });
  await expect.poll(() => begun(page)).toEqual([{ id: "call-1", link: null, engine: null, microphones: [] }]);
});

test("the recorder waits after an error and then asks again", async ({ page }) => {
  await page.clock.install();
  await openDesktop(page);
  await expect.poll(async () => (await claims(page)).open).toBe(1);
  await answerClaim(page, { refuse: true });
  await page.clock.runFor(1_000);
  expect((await claims(page)).asked).toBe(1);
  await page.clock.runFor(5_000);
  await expect.poll(async () => await claims(page)).toEqual({ asked: 2, open: 1, most: 1 });
});

for (const [name, options] of [
  ["Skydocked for Windows", { system: "Windows NT 10.0; Win64; x64" }], ["the offline demo", { path: "/?demo" }], ["quick chat", { path: "/?quick=palette" }],
] as const) {
  test(`${name} asks for no recording`, async ({ page }) => {
    await openDesktop(page, options);
    await page.waitForTimeout(500);
    expect(await claims(page)).toEqual({ asked: 0, open: 0, most: 0 });
  });
}

test("a next step becomes a private reminder in its exact words", async ({ page }) => {
  await openDesktop(page);
  await (await openSettingsPage(page, "meetings")).getByRole("button", { name: "Open Offer review" }).click();
  const remind = report(page).getByRole("button", { name: "Remind me: Raise the offer. Then call back" });
  await remind.click();
  const editor = page.getByRole("dialog", { name: "Private reminder" });
  await expect(editor.getByRole("textbox", { name: /^Reminder/ })).toHaveValue("Raise the offer. Then call back");
  await editor.getByRole("button", { name: "Save reminder" }).click();
  await expect(editor).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "remindedOf"))).toEqual({ meeting: "call-1", quote: "Raise the offer. Then call back" });
});

test("the chat shows one report card for a call, and an old note stays text", async ({ page }) => {
  await openDesktop(page, { notes: [
    { text: "Notes from before.", from: {} },
    { text: "The report could not be written.", from: { meeting: "call-1" } },
    { text: "Here is the report of your call.", from: { meeting: "call-1" } },
  ] });
  await expect(messages(page).getByText("Notes from before.")).toBeVisible();
  await expect(messages(page).getByRole("button", { name: "Offer review Meeting report" })).toHaveCount(1);
  await expect(messages(page).getByText("Here is the report of your call.")).toHaveCount(0);
});

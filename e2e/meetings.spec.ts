import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

const link = "https://meet.google.com/abc-defg-hij";
const startedAt = "2026-02-12T12:00:00Z";
const call = {
  id: "call-1", startedAt, name: "Pip", code: "abc-defg-hij", status: "waiting", useModel: false, muted: false,
  chat: "unavailable", count: 0, recent: [] as string[], warning: "",
};
const saved = { id: call.id, startedAt, finishedAt: "2026-02-12T12:20:00Z", hasNotes: true, summary: false, notice: "" };

async function setup(page: Page) {
  const data = {
    available: true, canSignIn: true, signingIn: false, hasProfile: false, error: "",
    active: null as typeof call | null, history: [] as typeof saved[],
  };
  const joins: unknown[] = [];
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [] } }));
  await page.route("**/v1/subagents?*", (route) => route.fulfill({ json: { subagents: [] } }));
  await page.route("**/v1/browser/setup", (route) => route.fulfill({ json: { state: "unsupported" } }));
  await page.route("**/v1/meetings/bots/**", (route) => {
    const request = route.request();
    const action = new URL(request.url()).pathname.split("/").slice(5).join("/");
    switch (request.method() + " " + action) {
      case "GET ": break;
      case "POST sign-in":
        data.signingIn = true;
        break;
      case "DELETE profile":
        data.hasProfile = false;
        break;
      case "POST join":
        joins.push(request.postDataJSON());
        if (request.postDataJSON().link !== link) return route.fulfill({ status: 400, json: { error: "Paste a Google Meet link." } });
        data.active = { ...call };
        break;
      case "POST call-1/mute":
        if (data.active) data.active.muted = request.postDataJSON().muted;
        break;
      case "POST call-1/leave":
      case "POST call-1/skip-summary":
        data.active = null;
        data.history = [saved];
        break;
      case "GET notes/call-1":
        return route.fulfill({ json: {
          notes: "Decisions\n• Jo: We agreed to release on Friday. <b>Plain text</b>",
          captions: "Ana: How is the release going?\nJo: We agreed to release on Friday.",
        } });
      case "DELETE notes/call-1":
        data.history = [];
        break;
      default: return route.fulfill({ status: 404, json: { error: "No such operation" } });
    }
    return route.fulfill({ json: data });
  });
  await openApp(page, "/?demo&agentd&bot=pip");
  // A closed dialog stays in the page until its animation ends, next to the one that opens after it.
  const panel = page.getByRole("dialog", { name: "Google Meet" }).and(page.locator(":not(.is-closing)"));
  return {
    data, joins, panel,
    open: page.getByRole("button", { name: "Add meeting", exact: true }),
    field: panel.getByLabel("Google Meet link"),
    consent: panel.getByRole("checkbox", { name: /I have permission/ }),
    join: panel.getByRole("button", { name: "Join meeting" }),
  };
}

test("start a local meeting, reopen it, leave and read or delete plain-text notes", async ({ page }, info) => {
  const { data, joins, panel, open, field, consent, join } = await setup(page);
  await open.click();
  await expect(panel.getByText("Pip (notes)")).toBeVisible();
  await field.fill(link);
  await expect(join).toBeDisabled();
  await expect(panel.getByRole("switch", { name: "Use the Bot’s model" })).not.toBeChecked();
  const replies = panel.getByRole("switch", { name: "Reply in Meet chat" });
  await expect(replies).not.toBeChecked();
  await replies.click();
  await consent.check();
  await panel.screenshot({ path: info.outputPath("join-meeting.png") });
  await join.click();
  await expect(panel.getByText(/Waiting for the host/)).toBeVisible();
  expect(joins).toEqual([{ link, consent: true, useModel: false, signedIn: false, replies: true }]);
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  data.active = { ...call, status: "taking_notes", count: 1, chat: "ready", recent: ["Jo: We agreed to release on Friday."] };
  await page.getByRole("button", { name: "View meeting" }).click();
  await expect(panel.getByText(/say or type “Pip, what did we decide/)).toBeVisible();
  await expect(panel.getByText("Jo: We agreed to release on Friday.")).toBeVisible();
  await panel.screenshot({ path: info.outputPath("live-notes.png") });
  await panel.getByRole("button", { name: "Stop answering questions" }).click();
  await expect(panel.getByText("Pip takes notes and answers nobody in the call.")).toBeVisible();
  await panel.screenshot({ path: info.outputPath("muted.png") });
  await panel.getByRole("button", { name: "Answer questions again" }).click();
  await expect(panel.getByText(/say or type “Pip, what did we decide/)).toBeVisible();
  data.active.status = "reconnecting";
  await expect(panel.getByText("Waiting for Meet to reconnect…")).toBeVisible();
  await expect(panel.getByText("Jo: We agreed to release on Friday.")).toBeVisible();
  await expect(panel.getByText(/say or type “Pip, what did we decide/)).toHaveCount(0);
  await panel.getByRole("button", { name: "Leave meeting" }).click();
  await expect(panel.getByText("Past meetings")).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(field).toHaveValue("");
  await panel.getByRole("button", { name: /Caption excerpts/ }).click();
  await expect(panel.getByText(/<b>Plain text<\/b>/)).toBeVisible();
  await expect(panel.getByText(/How is the release going/)).toHaveCount(0);
  await panel.getByRole("button", { name: "Show captions" }).click();
  await expect(panel.getByText(/How is the release going/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Copy captions" })).toBeVisible();
  await panel.getByRole("button", { name: "Hide captions" }).click();
  await expect(panel.getByText(/How is the release going/)).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("release on Friday");
  await panel.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete meeting notes?" }).getByRole("button", { name: "Delete" }).click();
  await expect(panel.getByText("Past meetings")).toHaveCount(0);
  expect(data.history).toEqual([]);
});

test("an active meeting reopens with its captions after a page reload and a collapsed sidebar", async ({ page }) => {
  const { data, panel } = await setup(page);
  data.active = { ...call, status: "taking_notes", count: 1, chat: "ready", recent: ["Jo: We agreed to release on Friday."] };
  const reopen = async () => {
    await page.getByRole("button", { name: "View meeting" }).click();
    await expect(panel.getByText("Jo: We agreed to release on Friday.")).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
  };
  await page.reload();
  await reopen();
  await page.getByRole("button", { name: /^Toggle sidebar/ }).click();
  await reopen();
});

test("a signed-in Bot joins with its account unless you choose guest, and the model stays off until you ask", async ({ page }) => {
  const { panel, data, joins, open, field, join, consent } = await setup(page);
  await open.click();
  await panel.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(panel.getByText(/close the Chrome window/)).toBeVisible();
  await field.fill(link);
  await consent.check();
  await expect(join).toBeDisabled();
  data.signingIn = false;
  data.hasProfile = true;
  const profile = panel.getByRole("checkbox", { name: /saved Google profile/ });
  await expect(profile).toBeVisible();
  await expect(profile).toBeChecked();
  await expect(panel.getByText(/Joining with the Google account you saved for Pip/)).toBeVisible();
  await profile.uncheck();
  await expect(panel.getByText(/Meet often turns away guest note takers/)).toBeVisible();
  await profile.check();
  await panel.getByRole("switch", { name: "Use the Bot’s model" }).click();
  await expect(panel.getByText(/Sends captions to the Bot’s model provider/)).toBeVisible();
  await join.click();
  await expect(panel.getByRole("button", { name: "Cancel join" })).toBeVisible();
  expect(joins).toEqual([{ link, consent: true, useModel: true, signedIn: true, replies: false }]);
  await panel.getByRole("button", { name: "Cancel join" }).click();
  const remove = async () => {
    await panel.getByRole("button", { name: "Remove profile" }).click();
    const dialog = page.getByRole("dialog", { name: "Remove Google profile?" }).and(page.locator("dialog[open]"));
    await dialog.getByRole("button", { name: "Remove profile" }).click();
    // A closed dialog leaves the accessibility tree before its exit animation ends.
    await expect(page.locator('dialog[aria-label="Remove Google profile?"]')).toHaveCount(0);
  };
  await profile.uncheck();
  await page.route("**/v1/meetings/bots/*/profile", (route) => route.fulfill({ status: 409, json: { error: "Close the Google sign-in window first." } }), { times: 1 });
  await remove();
  await expect(panel.getByRole("alert")).toContainText("Close the Google sign-in window first.");
  await expect(profile).not.toBeChecked();
  await remove();
  await expect(profile).toHaveCount(0);
  data.hasProfile = true;
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  await open.click();
  await expect(profile).toBeChecked();
});

test("a bad link is editable and the panel fits a small window", async ({ page }, info) => {
  const { open, field, consent, join, panel, data } = await setup(page);
  await page.setViewportSize({ width: 360, height: 570 });
  await open.click();
  await field.fill("https://example.com/wrong");
  await consent.check();
  await join.click();
  await expect(panel.getByRole("alert")).toContainText("Paste a Google Meet link");
  await expect(field).toHaveValue("https://example.com/wrong");
  expect(await panel.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("narrow-meeting.png") });
  await field.fill(link);
  await join.click();
  await expect(panel.getByText(/Waiting for the host/)).toBeVisible();
  data.active = { ...call, status: "listening" };
  await expect(panel.getByText(/Meet chat is unavailable/)).toBeVisible();
  data.active = null;
  data.history = [{ ...saved, hasNotes: false, notice: "Meet refused entry. Ask the host to allow this Bot." }];
  await expect(panel.getByText(/Meet refused entry/)).toBeVisible();
});

test("use excerpts without waiting for a slow summary once the Bot has left", async ({ page }) => {
  const { panel, data } = await setup(page);
  data.active = { ...call, status: "finishing", count: 1, useModel: true };
  await page.getByRole("button", { name: /^(Add|View) meeting$/ }).click();
  await expect(panel.getByText(/Bot has left/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Leave meeting" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Use saved excerpts" }).click();
  await panel.getByRole("button", { name: /Caption excerpts/ }).click();
  await expect(panel.getByText(/We agreed to release on Friday/)).toBeVisible();
});

test("the existing calendar suggestion opens Meet without sending a chat message", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 960 });
  const { panel } = await setup(page);
  const details = page.locator("#identity");
  if ((await details.getAttribute("aria-expanded")) === "false") await details.click();
  await page.getByRole("button", { name: "Add to meeting" }).click();
  await expect(panel).toBeVisible();
  await expect(page.locator("#messages")).not.toContainText("Add to meeting");
});

test("removing a Google profile is still possible without a browser installed", async ({ page }) => {
  const { panel, data, open } = await setup(page);
  Object.assign(data, { available: false, canSignIn: false, hasProfile: true });
  await open.click();
  await expect(panel.getByText(/Install Chrome/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Join meeting" })).toHaveCount(0);
  const remove = panel.getByRole("button", { name: "Remove profile" });
  await remove.click();
  await page.getByRole("dialog", { name: "Remove Google profile?" }).getByRole("button", { name: "Remove profile" }).click();
  await expect(remove).toHaveCount(0);
  expect(data.hasProfile).toBe(false);
});

test("the meeting button leaves space for a long Bot name beside the drawer button", async ({ page }) => {
  const { open } = await setup(page);
  await expect(open).toBeVisible();
  await page.locator(".identity-name").evaluate((title) => { title.textContent = "M".repeat(40); });
  for (const width of [360, 540, 619, 620, 1100]) {
    await page.setViewportSize({ width, height: 720 });
    const header = page.locator(".chat-head");
    await expect.poll(() => header.evaluate((head) => {
      const rect = (selector: string) => head.querySelector(selector)!.getBoundingClientRect();
      const meeting = rect(".meet-open");
      const bot = rect(".identity");
      return rect(".menu-button").right <= meeting.left && meeting.right <= bot.left && bot.right <= rect(".share").left;
    })).toBe(true);
  }
});

async function openDesktop(page: Page, system: string) {
  await page.addInitScript(({ userAgent, call, saved }) => {
    Object.defineProperty(navigator, "userAgent", { value: userAgent });
    let active: object | null = null;
    let history: object[] = [];
    const callbacks = new Map<number, (value: unknown) => void>();
    let ready: Promise<void>;
    const hold = () => { ready = new Promise((resolve) => window.addEventListener("register-test-bots", () => resolve(), { once: true })); };
    window.addEventListener("hold-test-bots", hold);
    hold();
    const commands = {
      home_status: () => ({ kind: "local" }),
      load_documents: () => ({ onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
      chat_reminders: () => ({ items: [] }),
      provider_overview: () => ({ configured: { provider: "fake" }, cli: [] }),
      desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" } }),
      follow: ({ updates }: { updates: { id: number } }) => callbacks.get(updates.id)?.({ index: 0, message: { kind: "opening", lastSeq: 0 } }),
      multi_agent: ({ action }: { action: { kind: string } }) => action.kind === "syncAgents" ? ready : { rooms: [], subagents: [] },
      reset_conversations: () => { if (Object.hasOwn(window, "refuseReset")) throw new Error("Skydocked is offline"); },
      meeting: ({ action }: { action: { kind: string } }) => {
        if (action.kind === "join") active = call;
        return { available: true, canSignIn: true, active, history };
      },
      list_playing_programs: () => Reflect.get(window, "programs") ?? [],
      voice_status: () => ({ engine: { state: "missing", detail: "" }, installed: ["parakeet"] }),
      start_meeting_recording: ({ options }: { options: { app: string | null; useModel: boolean } }) => {
        Object.assign(window, { recordingOptions: options });
        active = { ...call, code: "", chat: "off", status: "listening", recording: { app: options.app }, useModel: options.useModel };
        return { available: true, canSignIn: true, active, history };
      },
      mute_meeting_recording: ({ muted }: { muted: boolean }) => {
        active = { ...active, muted, status: "taking_notes", count: 1, recent: ["Others: We agreed on Friday."] };
        return { available: true, canSignIn: true, active, history };
      },
      stop_meeting_recording: () => {
        active = null;
        history = [saved];
        return { available: true, canSignIn: true, active, history };
      },
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (run: (value: unknown) => void) => callbacks.set(callbacks.size + 1, run).size,
        unregisterCallback() {},
        invoke: async (command: keyof typeof commands, args: never) => commands[command]?.(args) ?? null,
      },
    });
  }, { userAgent: `Mozilla/5.0 (${system})`, call, saved });
  await page.goto("/");
  const header = page.locator(".chat-head");
  await expect(header.getByRole("button", { name: "Share" })).toBeVisible();
  return header;
}

/** Runs behind an open dialog, as it does when agentd answers late. */
const startOver = (page: Page) => page.evaluate(async () => {
  const actions = "/src/ui/actions.ts";
  await (await import(actions) as { startOver(): Promise<void> }).startOver();
});

test("Skydocked for Windows leaves out the meeting button", async ({ page }) => {
  const header = await openDesktop(page, "Windows NT 10.0; Win64; x64");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(header.getByRole("button", { name: "Add meeting" })).toHaveCount(0);
});

test("an open meeting dialog waits while its Bot starts over", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64");
  const send = (name: string) => page.evaluate((type) => window.dispatchEvent(new Event(type)), name);
  await send("register-test-bots");
  await header.getByRole("button", { name: "Add meeting" }).click();
  const panel = page.getByRole("dialog", { name: "Google Meet" });
  await page.getByRole("button", { name: /to a Google Meet call instead/ }).click();
  await panel.getByLabel("Google Meet link").fill(link);
  await send("hold-test-bots");
  await startOver(page);
  await expect(panel.getByText(/getting this Bot ready/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Join meeting" })).toHaveCount(0);
  await send("register-test-bots");
  await page.getByRole("button", { name: /to a Google Meet call instead/ }).click();
  await expect(panel.getByLabel("Google Meet link")).toHaveValue("");
});

test("the header follows a call that starts from an open dialog after Start over is refused", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await header.getByRole("button", { name: "Add meeting" }).click();
  await page.evaluate(() => Object.assign(window, { refuseReset: true }));
  await startOver(page);
  const panel = page.getByRole("dialog", { name: "Google Meet" });
  await page.getByRole("button", { name: /to a Google Meet call instead/ }).click();
  await panel.getByLabel("Google Meet link").fill(link);
  await panel.getByRole("checkbox", { name: /I have permission/ }).check();
  await panel.getByRole("button", { name: "Join meeting" }).click();
  await expect(panel.getByText(/Waiting for the host/)).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(header.getByRole("button", { name: "View meeting" })).toBeVisible();
});

test("desktop meeting controls wait for registration and fit beside Share", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64");
  const open = header.getByRole("button", { name: "Add meeting" });
  await expect(open).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await expect(open).toBeVisible();
  await header.locator(".identity-name").evaluate((title) => { title.textContent = "M".repeat(40); });
  for (const width of [1280, 620, 540, 460, 360, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(() => header.evaluate((head) => {
      const boxes = Array.from(head.querySelectorAll("button"), (button) => button.getBoundingClientRect())
        .filter((box) => box.width).sort((a, b) => a.left - b.left);
      return boxes.every((box, i) => !i || box.left >= boxes[i - 1].right);
    })).toBe(true);
  }
  await open.click();
  await page.getByRole("button", { name: /to a Google Meet call instead/ }).click();
  await expect(page.getByLabel("Google Meet link")).toBeVisible();
});

test("record a call on this computer without a link, a preview or a Bot in the call", async ({ page }, info) => {
  const header = await openDesktop(page, "X11; Linux x86_64");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await header.getByRole("button", { name: "Add meeting" }).click();
  const panel = page.getByRole("dialog", { name: "Google Meet" });
  const program = panel.getByLabel("Where is the call?");
  await expect(program).toHaveValue("");
  await expect(panel).toContainText("including music");
  // The browser appears once the call plays sound.
  await page.evaluate(() => Object.assign(window, { programs: ["Spotify", "Chromium"] }));
  await expect(program).toHaveValue("Chromium");
  await expect(panel).toContainText("Muting yourself in the call does not mute this recording");
  await page.screenshot({ path: info.outputPath("record.png") });
  await panel.getByRole("button", { name: "Start recording" }).click();
  await expect(panel).toContainText("Waiting for the first words");
  expect(await page.evaluate(() => Reflect.get(window, "recordingOptions"))).toEqual({
    app: "Chromium", useModel: false, microphones: [], engine: { runtime: "model", id: "parakeet", language: "" },
  });
  await expect(header.locator(".meet-open")).toHaveText("Recording");
  await panel.getByRole("button", { name: "Mute my microphone here" }).click();
  await expect(panel).toContainText("Others: We agreed on Friday.");
  await expect(panel).not.toContainText("and your microphone");
  await page.screenshot({ path: info.outputPath("recording.png") });
  await panel.getByRole("button", { name: "Stop recording" }).click();
  await expect(panel.locator(".meet-record")).toBeVisible();
  await expect(header.getByRole("button", { name: "Add meeting" })).toBeVisible();
  await panel.getByRole("button", { name: /Send .* to a Google Meet call instead/ }).click();
  await expect(panel.getByLabel("Google Meet link")).toBeVisible();
});

test("set up the browser from the meeting dialog, retry a failure and go on to join", async ({ page }) => {
  const { data, panel, open, field } = await setup(page);
  data.available = false;
  let state: Record<string, unknown> = { state: "missing" };
  const starts: string[] = [];
  await page.route("**/v1/browser/setup", (route) => {
    if (route.request().method() === "POST") {
      starts.push("start");
      state = starts.length === 1
        ? { state: "failed", error: "The download was interrupted. Check your internet connection, then try again." }
        : { state: "installing", received: 75_000_000, total: 150_000_000 };
    }
    return route.fulfill({ json: state });
  });
  await open.click();
  await expect(panel.getByText("separate from the browser you use")).toBeVisible();
  expect(starts).toEqual([]);
  await panel.getByRole("button", { name: "Set up browser" }).click();
  await expect(panel.getByRole("alert")).toContainText("interrupted");
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByRole("progressbar", { name: "Browser download" })).toHaveAttribute("aria-valuenow", "50");
  data.available = true;
  state = { state: "ready" };
  await expect(field).toBeVisible();
  expect(starts).toHaveLength(2);
});

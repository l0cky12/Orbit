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
    available: true, guestWindow: false, supportsAvatarVideo: false, supportsAvatarMotion: false, canSignIn: true, signingIn: false, hasProfile: false, error: "",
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
  await expect(panel.getByText("Pip (AI Bot) - transcribing")).toBeVisible();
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
  await panel.getByRole("button", { name: "Stop replying" }).click();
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

test("changing the Bot’s avatar preserves the guest form and keeps the photo out of the join request", async ({ page }) => {
  const { panel, open, field, consent, join, joins } = await setup(page);
  await open.click();
  await field.fill(link);
  await consent.check();
  const avatar = panel.getByRole("img", { name: "Pip’s Skydocked avatar" });
  await expect(avatar.locator("svg")).toBeVisible();
  await expect(panel).toContainText("Shown in Skydocked");
  const png = await avatar.screenshot({ animations: "disabled" });
  await panel.getByRole("button", { name: "Change avatar" }).click();
  const editor = page.getByRole("dialog", { name: "Pip's avatar" });
  await editor.getByLabel("Choose photo").setInputFiles({ name: "pip.png", mimeType: "image/png", buffer: png });
  await expect(editor.locator(".create-face img")).toBeVisible();
  await editor.getByRole("button", { name: "Save" }).click();
  const photo = avatar.locator("img");
  await expect(photo).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  const savedPhoto = await photo.getAttribute("src");
  await expect(field).toHaveValue(link);
  await expect(consent).toBeChecked();
  expect(joins).toEqual([]);
  await join.click();
  await expect(panel.getByText(/Waiting for the host/)).toBeVisible();
  await expect(photo).toHaveAttribute("src", savedPhoto!);
  expect(joins).toEqual([{ link, consent: true, useModel: false, signedIn: false, replies: false }]);
});

test("Add meeting shares the updated photo by default for a background guest", async ({ page }) => {
  const { panel, open, data, field, consent, join, joins } = await setup(page);
  data.supportsAvatarMotion = data.supportsAvatarVideo = data.hasProfile = true;
  await open.click();
  await field.fill(link);
  const share = panel.getByRole("checkbox", { name: "Share avatar as video in Meet" });
  await field.fill("https://meet.google.com/aaa-bbbb-ccc");
  await expect(share).toBeChecked();
  await field.fill(link);
  await panel.getByText("Profile options").click();
  const profile = panel.getByRole("checkbox", { name: /saved Google profile/ });
  await profile.check();
  await expect(share).toHaveCount(0);
  await profile.uncheck();
  await expect(share).toBeChecked();
  const red = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 80;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 80, 80);
    return canvas.toDataURL().split(",")[1]!;
  });
  await panel.getByRole("button", { name: "Change avatar" }).click();
  const editor = page.getByRole("dialog", { name: "Pip's avatar" });
  await editor.getByLabel("Choose photo").setInputFiles({ name: "red.png", mimeType: "image/png", buffer: Buffer.from(red, "base64") });
  await expect(editor.locator(".create-face img")).toBeVisible();
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByRole("img", { name: "Avatar video preview" })).toBeVisible();
  await consent.check();
  await join.click();
  await expect(panel.getByText(/Waiting for the host/)).toBeVisible();
  expect(joins).toHaveLength(1);
  const source = (joins[0] as { avatarFrame: { body: string; eyes?: unknown; poses: unknown[] } }).avatarFrame;
  expect(source.eyes).toBeUndefined();
  expect(source.poses).toHaveLength(120);
  const frame = Buffer.from(source.body, "base64");
  const area = 220 * 220;
  expect(frame.length).toBe(area * 3);
  const center = 55 * 110 + 55;
  expect(frame[110 * 220 + 110]).toBeCloseTo(81, -1);
  expect(frame[area + center]).toBeCloseTo(90, -1);
  expect(frame[area * 5 / 4 + center]).toBeCloseTo(240, -1);
});

test("reduced motion starts with a still and animation can be switched off independently", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { panel, open, data, field, consent, join, joins } = await setup(page);
  data.supportsAvatarMotion = data.supportsAvatarVideo = true;
  await open.click();
  await field.fill(link);
  const motion = panel.getByRole("checkbox", { name: "Animate avatar" });
  await expect(motion).not.toBeChecked();
  await motion.check();
  await expect(panel.getByRole("img", { name: "Avatar video preview" })).toBeVisible();
  await motion.uncheck();
  await consent.check();
  await join.click();
  await expect(panel.getByText(/Waiting for the host/)).toBeVisible();
  expect((joins[0] as { avatarFrame: string }).avatarFrame.length).toBe(460800);
});

test("avatar opt-out survives a failed join and link edits, then resets for the next meeting", async ({ page }) => {
  const { panel, open, data, field, consent, join, joins } = await setup(page);
  data.supportsAvatarVideo = true;
  await open.click();
  await field.fill("https://example.com/wrong");
  const share = panel.getByRole("checkbox", { name: /Share avatar/ });
  await expect(share).toBeChecked();
  await share.uncheck();
  await consent.check();
  await join.click();
  await expect(panel.getByRole("alert")).toContainText("Paste a Google Meet link");
  await field.fill(link);
  await expect(share).not.toBeChecked();
  await join.click();
  await expect(panel.getByText(/Waiting for the host/)).toBeVisible();
  expect(joins.map(request => Object.hasOwn(request as object, "avatarFrame"))).toEqual([false, false]);
  await panel.getByRole("button", { name: "Cancel join" }).click();
  await field.fill(link);
  await expect(share).toBeChecked();
  await expect(panel.getByRole("img", { name: "Avatar video preview" })).toBeVisible();
});

test("a refused guest can inspect the result and close the window without another join", async ({ page }) => {
  const { data, joins, panel } = await setup(page);
  data.active = { ...call, status: "refused", warning: "Google denied the meeting lookup (HTTP 403)." };
  await page.reload();
  await page.getByRole("button", { name: "View meeting" }).click();
  await expect(panel).toContainText("HTTP 403");
  await expect(panel).toContainText("guest window is offline");
  await expect(panel).not.toContainText(/Waiting for the host|Leave meeting|Stop replying|Cancel join/);
  await panel.getByRole("button", { name: "Close guest window" }).click();
  await expect(panel.getByText("Past meetings")).toBeVisible();
  expect(data.active).toBeNull();
  expect(joins).toEqual([]);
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

test("the manual form defaults to guest and keeps signed-in and model use opt-in", async ({ page }) => {
  const { panel, data, joins, open, field, join, consent } = await setup(page);
  await open.click();
  const options = panel.getByText("Profile options");
  await expect(panel.getByRole("button", { name: "Sign in with Google" })).toHaveCount(0);
  await options.click();
  await panel.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(panel.getByText(/close the Chrome window/)).toBeVisible();
  await field.fill(link);
  await consent.check();
  await expect(join).toBeDisabled();
  data.signingIn = false;
  data.supportsAvatarVideo = data.hasProfile = true;
  const profile = panel.getByRole("checkbox", { name: /saved Google profile/ });
  await expect(profile).toBeVisible();
  await expect(profile).not.toBeChecked();
  await expect(panel.getByRole("checkbox", { name: /Share avatar/ })).toBeChecked();
  await profile.check();
  await expect(panel.getByRole("button", { name: "Change avatar" })).toHaveCount(0);
  await expect(panel.getByText(/Joining with the Google account you saved for Pip/)).toBeVisible();
  await profile.uncheck();
  await expect(panel.getByText(/Joining as a guest/)).toBeVisible();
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
  await options.click();
  await expect(profile).not.toBeChecked();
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
  await expect(panel.getByText(/Joining as a guest/)).toBeVisible();
  await options.click();
  await expect(profile).not.toBeChecked();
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

async function openDesktop(page: Page, system: string, guestWindow = false, guestEntry = "automaticChrome") {
  await page.addInitScript(({ userAgent, call, saved, guestWindow, guestEntry }) => {
    Object.defineProperty(navigator, "userAgent", { value: userAgent });
    let active: (typeof call & { guestPrompt?: string; assisted?: boolean; avatarVideo?: boolean; integrated?: boolean; tabVisible?: boolean }) | null = null;
    let offer: { id: string; codes: string[]; name: string; token: string } | null = null;
    let emit: (event: object) => void;
    let history: typeof saved[] = [];
    const hasProfile = true;
    window.addEventListener("meet-name", () => {
      if (active) active.guestPrompt = "name";
    });
    window.addEventListener("meet-ready", () => {
      if (active) active.guestPrompt = "ready";
    });
    for (const status of ["requesting", "waiting"]) {
      window.addEventListener("meet-" + status, () => {
        if (active) active = { ...active, status, useModel: true };
      });
    }
    window.addEventListener("meet-captions", () => {
      if (active) active = { ...active, status: "taking_notes", count: 1, chat: "ready", recent: ["Jo: Friday."] };
    });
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
      follow: ({ updates }: { updates: { id: number } }) => {
        const callback = callbacks.get(updates.id);
        let index = 0;
        callback?.({ index: index++, message: { kind: "opening", lastSeq: 0 } });
        emit = (event) => callback?.({ index: index++, message: { kind: "events", events: [{ ...event, seq: index, at: "2026-01-01T00:00:00Z" }] } });
      },
      send_message: ({ text, turnId }: { text: string; turnId: string }) => {
        offer = { id: call.id, codes: [call.code], name: "Pip", token: "once" };
        emit({ kind: "chat_pending", text, turnId, notice: "Can people talk to me in this call?", meetingText: true, meetingId: call.id });
      },
      multi_agent: ({ action }: { action: { kind: string } }) => action.kind === "syncAgents" ? ready : { rooms: [], subagents: [] },
      reset_conversations: () => { if (Object.hasOwn(window, "refuseReset")) throw new Error("Skydocked is offline"); },
      meeting: ({ action }: { action: { kind: string; action?: string; choice?: { mode: string; entry?: string; avatarFrame?: unknown }; muted?: boolean } }) => {
        if (action.kind === "privateTab") {
          if (active?.tabVisible === undefined) throw new Error("No private tab");
          if (action.action === "preview") {
            const jpeg = document.createElement("canvas").toDataURL("image/jpeg").split(",")[1];
            return { visible: active.tabVisible, jpeg };
          }
          active.tabVisible = action.action === "popOut";
          return { visible: active.tabVisible };
        }
        if (action.kind === "join") active = guestWindow ? { ...call, status: "guest_window" } : call;
        if (action.kind === "signIn") throw new Error("Unexpected sign-in");
        if (action.kind === "decide") {
          Object.assign(window, { decision: action });
          offer = null;
          if (action.choice?.mode !== "cancel") active = guestEntry === "manual" || action.choice?.entry === "manual"
            ? { ...call, status: "guest_window", guestPrompt: "guest", useModel: true }
            : action.choice?.entry === "assisted" ? { ...call, status: "guest_window", assisted: true, avatarVideo: !!action.choice.avatarFrame, guestPrompt: "ready", useModel: true }
            : action.choice?.entry === "assistedBackground" ? { ...call, status: "guest_window", guestPrompt: "loading", assisted: true, tabVisible: false, useModel: true }
            : action.choice?.entry === "integratedAssisted" ? { ...call, status: "guest_window", guestPrompt: "ready", assisted: true, integrated: true, tabVisible: true, useModel: true }
            : action.choice?.entry === "integrated" ? { ...call, integrated: true, tabVisible: false, useModel: true }
            : guestWindow ? { ...call, status: "opening", guestPrompt: "media", avatarVideo: !!action.choice?.avatarFrame, useModel: true }
            : { ...call, status: "waiting", useModel: true };
        }
        if (action.kind === "mute" && active) active.muted = !!action.muted;
        if (action.kind === "leave") {
          active = null;
          history = [saved];
          emit({ kind: "turn_started", turnId: "recap", text: "Private recap. Friday.", from: { kind: "meeting", meetingId: call.id } });
          emit({ kind: "turn_ended", turnId: "recap", status: "completed", reason: "" });
        }
        if (action.kind === "notes") return { notes: "Decision from this meeting", captions: "Jo: Friday." };
        return { available: true, supportsAvatarVideo: guestWindow, supportsAvatarMotion: guestWindow, guestWindow, guestEntry, integrated: guestWindow, integratedAssisted: guestWindow, assistedBackground: guestEntry === "assistedBackground", guestElectron: guestWindow, canSignIn: true, active, offer, hasProfile, signingIn: false, history };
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
  }, { userAgent: `Mozilla/5.0 (${system})`, call, saved, guestWindow, guestEntry });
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
  await panel.getByLabel("Google Meet link").fill(link);
  await send("hold-test-bots");
  await startOver(page);
  await expect(panel.getByText(/getting this Bot ready/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Join meeting" })).toHaveCount(0);
  await send("register-test-bots");
  await expect(panel.getByLabel("Google Meet link")).toHaveValue("");
});

test("the header follows a call that starts from an open dialog after Start over is refused", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await header.getByRole("button", { name: "Add meeting" }).click();
  await page.evaluate(() => Object.assign(window, { refuseReset: true }));
  await startOver(page);
  const panel = page.getByRole("dialog", { name: "Google Meet" });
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
  await expect(page.getByLabel("Google Meet link")).toBeVisible();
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

test("a private link uses one guest card despite a saved profile, through admission, mute and saved recap", async ({ page }, info) => {
  const header = await openDesktop(page, "X11; Linux x86_64");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await expect(header.getByRole("button", { name: "Add meeting" })).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("join thtis metting " + link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  await expect(card).toContainText("abc-defg-hij");
  await expect(card).toContainText("model provider");
  await expect(card).toContainText("Pip (AI Bot) - transcribing");
  await expect(card).toContainText("Can people talk to me in this call?");
  await expect(card).not.toContainText(/sign.in|profile|account|email/i);
  await expect(card.locator("input")).toHaveCount(0);
  await expect(card.getByRole("button")).toHaveText(["Change avatar", "Just take notes", "Let people talk to me", "Cancel"]);
  await expect(card.getByRole("button", { name: "Just take notes" })).toBeEnabled();
  const choice = card.getByRole("button", { name: "Let people talk to me" });
  expect(await page.evaluate(() => "decision" in window)).toBe(false);
  await page.setViewportSize({ width: 360, height: 760 });
  await expect(choice).toBeEnabled();
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(page.locator(".app.is-single")).toBeVisible();
  await expect(page.locator(".details")).toBeHidden();
  await card.screenshot({ path: info.outputPath("meeting-invitation.png"), animations: "disabled" });
  await choice.click();
  await expect(card).toContainText("Waiting for the host");
  expect(await page.evaluate(() => Reflect.get(window, "decision"))).toEqual({
    kind: "decide", id: call.id, choice: { mode: "replies", code: call.code, token: "once", useModel: true },
  });
  await expect(card).not.toContainText("Taking notes");
  await page.evaluate(() => window.dispatchEvent(new Event("meet-captions")));
  await expect(card).toContainText("Taking notes");
  await card.getByRole("button", { name: "Stop replying" }).click();
  await expect(card).toContainText("answers nobody");
  await card.getByRole("button", { name: "Leave meeting" }).click();
  const recap = page.locator(".meet-message").filter({ hasText: "Private recap. Friday." });
  await recap.getByRole("button", { name: "View saved notes" }).click();
  await expect(page.getByRole("dialog", { name: "Google Meet" })).toContainText("Decision from this meeting");
});

test("Add meeting still lets the owner complete the local guest form manually", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64", true);
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await header.getByRole("button", { name: "Add meeting" }).click();
  const panel = page.getByRole("dialog", { name: "Google Meet" });
  await panel.getByLabel("Google Meet link").fill(link);
  await panel.getByRole("checkbox", { name: /I have permission/ }).check();
  await panel.getByRole("button", { name: "Join meeting" }).click();
  await expect(panel.getByRole("button", { name: "Copy guest name" })).toBeVisible();
  await expect(panel).toContainText("Ask to join");
  await expect(panel).not.toContainText(/Waiting for the host|Taking notes/);
});

test("manual chat entry shows the guest choice and name before waiting for admission", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64", true, "manual");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await expect(header.getByRole("button", { name: "Add meeting" })).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  await expect(card).toContainText("You’ll finish joining");
  await expect(card).not.toContainText(/automatic|sign.in|profile|account|email/i);
  await expect(card.getByRole("button")).toHaveText(["Change avatar", "Just take notes", "Let people talk to me", "Cancel"]);
  await card.getByRole("button", { name: "Just take notes" }).click();
  await expect(card).toContainText("Continue as guest");
  await expect(card).toContainText("Pip (AI Bot) - transcribing");
  await expect(card.getByRole("button", { name: "Copy guest name" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Cancel join" })).toBeVisible();
  await expect(card).not.toContainText(/Waiting for the host|Taking notes/);
  await page.evaluate(() => window.dispatchEvent(new Event("meet-name")));
  await expect(card).toContainText("Your name");
  await expect(card).toContainText("Ask to join");
  await expect(card).not.toContainText("Continue as guest");
  await page.evaluate(() => window.dispatchEvent(new Event("meet-captions")));
  await expect(card).toContainText("Taking notes");
  await expect(card.getByRole("button", { name: "Copy guest name" })).toHaveCount(0);
});

test("avatar video stays on across entry modes and refreshes when the avatar changes", async ({ page }, info) => {
  await openDesktop(page, "X11; Linux x86_64", true);
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  const share = card.getByRole("checkbox", { name: "Share avatar as video in Meet" });
  const preview = card.getByRole("img", { name: "Avatar video preview" });
  await expect(share).toBeChecked();
  await expect(preview).toBeVisible();
  const motion = card.getByRole("checkbox", { name: "Animate avatar" });
  await expect(motion).toBeChecked();
  const pixels = () => preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const first = await pixels();
  await expect.poll(async () => (await pixels()) !== first).toBe(true);
  await motion.uncheck();
  const before = await pixels();
  await card.getByRole("radio", { name: /Automatic in Electron/ }).check();
  await expect(share).toBeChecked();
  await card.getByRole("radio", { name: "Assisted", exact: true }).check();
  await expect(share).toBeChecked();
  await card.getByRole("button", { name: "Change avatar" }).click();
  const editor = page.getByRole("dialog", { name: /'s avatar$/ });
  await editor.getByRole("radiogroup", { name: "Shape" }).getByRole("radio", { checked: false }).first().click();
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(share).toBeChecked();
  await expect(preview).toBeVisible();
  await expect(motion).not.toBeChecked();
  await expect.poll(async () => (await pixels()) !== before).toBe(true);
  await motion.check();
  await card.screenshot({ path: info.outputPath("avatar-video.png"), animations: "disabled" });
  await card.getByRole("button", { name: "Just take notes" }).click();
  const choice = await page.evaluate(() => Reflect.get(window, "decision").choice);
  expect(choice.entry).toBe("assisted");
  const { background, body, eyes, poses } = choice.avatarFrame;
  expect(background.length).toBe(460800);
  expect(Buffer.from(body, "base64")[110 * 220 + 110]).toBeGreaterThan(80);
  expect(eyes.pixels.length).toBe(144 * 60 * 4);
  expect(poses).toHaveLength(120);
  expect(Math.min(...poses.map((p: { y: number }) => p.y))).toBeLessThan(25);
  expect(poses.some((p: { eyeRows: number }) => p.eyeRows < 15)).toBe(true);
  expect(poses.some((p: { gazeX: number }) => p.gazeX > 8)).toBe(true);
  expect(poses.some((p: { gazeX: number }) => p.gazeX < -8)).toBe(true);
  expect(JSON.stringify(choice).length).toBeLessThan(1048576);
  await expect(card).toContainText("check for the avatar before joining");
});

test("an explicit assisted default waits for a user click, then waits for the host", async ({ page }) => {
  await openDesktop(page, "X11; Linux x86_64", true, "assisted");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  await expect(card.getByRole("radio", { name: "Assisted", exact: true })).toBeChecked();
  await expect(card).toContainText("You click Ask to join");
  await card.getByRole("button", { name: "Let people talk to me" }).click();
  expect(await page.evaluate(() => Reflect.get(window, "decision"))).toMatchObject({
    kind: "decide", choice: { mode: "replies", entry: "assisted", useModel: true },
  });
  await expect(card).toContainText("Check Pip (AI Bot) - transcribing in Chrome");
  await expect(card).not.toContainText(/Requesting entry|Waiting for the host|Paste/);
  await page.evaluate(() => window.dispatchEvent(new Event("meet-name")));
  await expect(card.getByRole("button", { name: "Copy guest name" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("meet-waiting")));
  await expect(card).toContainText("Waiting for the host");
  await expect(card).not.toContainText("Ask to join");
});

test("a single invitation can use manual guest entry with the same private recap", async ({ page }) => {
  await openDesktop(page, "X11; Linux x86_64", true);
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  const manual = card.getByRole("radio", { name: "Manual" });
  await expect(manual).not.toBeChecked();
  const share = card.getByRole("checkbox", { name: /Share avatar/ });
  await expect(share).toBeChecked();
  await share.uncheck();
  await manual.check();
  await card.getByRole("button", { name: "Change avatar" }).click();
  const editor = page.getByRole("dialog", { name: /'s avatar$/ });
  const shape = editor.getByRole("radiogroup", { name: "Shape" }).getByRole("radio", { checked: false }).first();
  const chosen = await shape.getAttribute("data-shape");
  await shape.click();
  await editor.getByRole("button", { name: "Save" }).click();
  const avatar = card.getByRole("img", { name: /Skydocked avatar/ });
  await expect(avatar).toHaveAttribute("data-shape", chosen!);
  await expect(manual).toBeChecked();
  await expect(share).not.toBeChecked();
  await expect(card).toContainText("You’ll finish joining");
  await expect(card).not.toContainText("automatically");
  expect(await page.evaluate(() => "decision" in window)).toBe(false);
  await card.getByRole("button", { name: "Just take notes" }).click();
  expect(await page.evaluate(() => Reflect.get(window, "decision"))).toEqual({
    kind: "decide", id: call.id, choice: { mode: "notes", code: call.code, token: "once", useModel: true, entry: "manual" },
  });
  await expect(card.getByRole("button", { name: "Copy guest name" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("meet-captions")));
  await expect(card).toContainText("Taking notes");
  await expect(avatar).toHaveAttribute("data-shape", chosen!);
  await card.getByRole("button", { name: "Leave meeting" }).click();
  await expect(page.locator(".meet-message").filter({ hasText: "Private recap. Friday." })).toBeVisible();
});

test("the owner can submit in the same private browser without authorizing an automatic click", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64", true, "integrated");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await expect(header.getByRole("button", { name: "Add meeting" })).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  await card.getByRole("radio", { name: "Assisted in the private tab" }).check();
  await expect(card).toContainText("You click Ask to join");
  expect(await page.evaluate(() => "decision" in window)).toBe(false);
  await card.getByRole("button", { name: "Just take notes" }).click();
  await expect(card).toContainText("in the private tab");
  await expect(card).toContainText("yourself within five minutes");
  await expect(card).not.toContainText(/Chrome|Waiting for the host/);
  expect(await page.evaluate(() => Reflect.get(window, "decision").choice.entry)).toBe("integratedAssisted");
  await card.getByRole("button", { name: "Dock tab" }).click();
  await expect(card).toContainText("Pop out tab to finish joining");
});

test("Chrome stays out of sight until the owner shows Meet to join", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64", true, "assistedBackground");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await expect(header.getByRole("button", { name: "Add meeting" })).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  await expect(card.getByRole("radio", { name: "Assisted in the background" })).toBeChecked();
  await expect(card.getByRole("radio", { name: "Assisted", exact: true })).toBeVisible();
  await expect(card).toContainText("Ask to join or Join now yourself");
  await card.getByRole("button", { name: "Just take notes" }).click();
  await expect(card).toContainText("Preparing Google Meet");
  expect(await page.evaluate(() => Reflect.get(window, "decision").choice.entry)).toBe("assistedBackground");
  await expect(card).not.toContainText("Ready for you to join");
  await page.evaluate(() => window.dispatchEvent(new Event("meet-ready")));
  await expect(card).toContainText("Ready for you to join");
  await expect(card.getByText(/preview/i)).toHaveCount(0);
  await card.getByRole("button", { name: "Show Meet" }).click();
  await expect(card.getByRole("button", { name: "Hide Meet" })).toBeVisible();
  await card.getByRole("button", { name: "Hide Meet" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("meet-waiting")));
  await expect(card).toContainText("Waiting for the host");
  await expect(card.getByRole("button", { name: "Show Meet" })).toBeVisible();
});

test("the integrated private browser waits for approval and keeps one tab through preview, pop out and docking", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64", true, "integrated");
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await expect(header.getByRole("button", { name: "Add meeting" })).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  await expect(card.getByRole("radio", { name: "Integrated private browser (Electron)" })).toBeChecked();
  await expect(card.getByRole("radio", { name: "Automatic in Chrome" })).not.toBeChecked();
  await expect(card).toContainText("request entry once");
  expect(await page.evaluate(() => "decision" in window)).toBe(false);
  await card.getByRole("button", { name: "Just take notes" }).click();
  await expect(card).toContainText("Waiting for the host");
  expect(await page.evaluate(() => Reflect.get(window, "decision").choice.entry)).toBe("integrated");
  const preview = card.getByRole("img", { name: /Live preview/ });
  await expect(preview).toHaveCount(0);
  await card.getByRole("button", { name: "Show preview" }).click();
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(300);
  await card.getByRole("button", { name: "Hide preview" }).click();
  await expect(preview).toHaveCount(0);
  await card.getByRole("button", { name: "Pop out tab" }).click();
  await card.getByRole("button", { name: "Dock tab" }).click();
  await expect(card.getByRole("button", { name: "Pop out tab" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("meet-captions")));
  await expect(card).toContainText("Taking notes");
  await card.getByRole("button", { name: "Leave meeting" }).click();
  await expect(page.locator(".meet-private")).toHaveCount(0);
});

test("the local guest window submits a chat invitation without an account or manual join step", async ({ page }) => {
  const header = await openDesktop(page, "X11; Linux x86_64", true);
  await page.evaluate(() => window.dispatchEvent(new Event("register-test-bots")));
  await expect(header.getByRole("button", { name: "Add meeting" })).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill(link);
  await draft.press("Enter");
  const card = page.locator(".meet-card");
  await expect(card.getByRole("radio", { name: "Automatic in Chrome" })).toBeChecked();
  await expect(card.getByRole("radio", { name: /Automatic in Electron/ })).not.toBeChecked();
  await expect(card).toContainText("click Ask to join");
  expect(await page.evaluate(() => "decision" in window)).toBe(false);
  await expect(card).toContainText("automatically", { timeout: 3000 });
  await expect(card).not.toContainText(/sign.in|profile|account|email/i);
  await expect(card.getByRole("button")).toHaveText(["Change avatar", "Just take notes", "Let people talk to me", "Cancel"]);
  await card.getByRole("button", { name: "Just take notes" }).click();
  await expect(card.getByRole("button", { name: "Copy guest name" })).toHaveCount(0);
  await expect(card).toContainText("Preparing meeting controls");
  await expect(card).toContainText("Avatar video is selected");
  expect(await page.evaluate(() => Reflect.get(window, "decision").choice.entry)).toBe("automaticChrome");
  expect(await page.evaluate(() => Reflect.get(window, "decision").choice.avatarFrame?.poses.length)).toBe(120);
  await expect(card).not.toContainText(/Waiting for the host|Ask to join|Taking notes/);
  await page.evaluate(() => window.dispatchEvent(new Event("meet-name")));
  await expect(card).toContainText("Entering the guest name");
  await expect(card).toContainText("Pip (AI Bot) - transcribing");
  await page.evaluate(() => window.dispatchEvent(new Event("meet-requesting")));
  await expect(card).toContainText("Requesting entry");
  await expect(card).toContainText("Meet hasn’t confirmed");
  await expect(card).not.toContainText("Waiting for the host");
  await page.evaluate(() => window.dispatchEvent(new Event("meet-waiting")));
  await expect(card).toContainText("Pip (AI Bot) - transcribing");
  await expect(card).toContainText("Waiting for the host");
  await expect(card.getByRole("button", { name: "Cancel join" })).toBeVisible();
  await expect(card).not.toContainText(/Ask to join|Taking notes/);
  await page.evaluate(() => window.dispatchEvent(new Event("meet-captions")));
  await expect(card).toContainText("Taking notes");
  await expect(card.getByRole("button", { name: "Copy guest name" })).toHaveCount(0);
});

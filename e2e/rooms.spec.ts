import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

test("room sends overlap and a failed send can be retried without losing the next draft", async ({ page }) => {
  const members = ["Weather", "Research"].map((name) => ({ id: name, name, sessionId: name, status: "idle" }));
  const room = { id: "test-room", title: "Morning", members, replyMode: "auto", speakerId: null, lastMessage: null, approvals: [], subagents: [] };
  const posts: { id: string; text: string }[] = [];
  const first = Promise.withResolvers<void>();
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [room] } }));
  await page.route("**/v1/rooms/test-room", (route) => route.fulfill({ json: { room: { ...room, messages: [] } } }));
  await page.route("**/v1/rooms/test-room/messages", async (route) => {
    posts.push(route.request().postDataJSON());
    if (posts.length === 1) {
      await first.promise;
      return route.fulfill({ status: 503, json: { error: "Try again" } });
    }
    return route.fulfill({ json: { result: "posted" } });
  });
  await openApp(page, "/?demo&agentd");
  await page.locator('[data-room="test-room"]').click();
  const input = page.getByRole("textbox", { name: "Message the room" });
  await expect(input).toHaveAttribute("placeholder", "Message the room or @ a Bot");
  await expect(page.locator(".room-empty")).toContainText("the Bots will decide who should respond");
  await input.fill("@Weather forecast");
  await input.press("Enter");
  try {
    await expect(input).toHaveValue("", { timeout: 2000 });
    await input.fill("@Research sources");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => posts.map(({ text }) => text)).toEqual(["@Weather forecast", "@Research sources"]);
    await input.fill("another question");
  } finally {
    first.resolve();
  }
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  await page.reload();
  await page.locator('[data-room="test-room"]').click();
  await expect(retry).toBeVisible();
  expect(posts).toHaveLength(2);
  await retry.click();
  await expect.poll(() => posts.length).toBe(3);
  expect(posts[2]).toEqual(posts[0]);
  expect(posts[1]?.id).not.toBe(posts[0]?.id);
  await expect(input).toHaveValue("another question");
});

test("Stop all can cancel selection before any Bot starts a turn", async ({ page }) => {
  const members = ["Weather", "Research"].map((name) => ({ id: name, name, sessionId: name, status: "idle" }));
  const lastMessage = { id: "one", kind: "user", text: "Will it rain tomorrow?" };
  const room = { id: "routing", title: "Morning", members, lastMessage, approvals: [], subagents: [] };
  let routing: true | undefined = true;
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [{ ...room, routing }] } }));
  await page.route("**/v1/rooms/routing", (route) => route.fulfill({ json: { room: { ...room, routing, messages: [lastMessage] } } }));
  await page.route("**/v1/rooms/routing/stop", (route) => {
    routing = undefined;
    return route.fulfill({ json: { stopped: true } });
  });
  await openApp(page, "/?demo&agentd");
  await page.locator('[data-room="routing"]').click();
  const activity = page.getByRole("group", { name: "Active Bots" });
  await expect(activity).toContainText("Choosing who should respond");
  await activity.getByRole("button", { name: "Stop all" }).click();
  await expect(activity).toHaveCount(0);
  expect(routing).toBeUndefined();
});

test("room matches out-of-order replies and stops only the chosen turn", async ({ page }) => {
  const members = ["Weather", "Research"].map((name) => ({ id: name, name, sessionId: name, turnId: name + "-turn", status: "running" }));
  const room = { id: "morning", title: "Morning", members, lastMessage: null, approvals: [], subagents: [] };
  const messages = [
    { id: "one", kind: "user", text: "@Weather forecast" },
    { id: "two", kind: "user", text: "@Research sources" },
    { id: "three", kind: "agent", text: "Three sources", authorName: "Research", authorId: "Research", requestId: "two" },
    { id: "four", kind: "agent", text: "Sunny", authorName: "Weather", authorId: "Weather", requestId: "one" },
  ];
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [room] } }));
  await page.route("**/v1/rooms/morning", (route) => route.fulfill({ json: { room: { ...room, messages } } }));
  await page.route("**/v1/sessions/Weather/stop", (route) => {
    members[0]!.status = "idle";
    return route.fulfill({ json: { result: "stopped" } });
  });
  await openApp(page, "/?demo&agentd");
  await page.locator('[data-room="morning"]').click();
  await expect(page.locator(".from-bot .quote")).toHaveText(["@Research sources", "@Weather forecast"]);
  const stop = page.getByRole("button", { name: "Stop Weather" });
  const request = page.waitForRequest("**/v1/sessions/Weather/stop");
  await stop.click();
  expect((await request).postDataJSON()).toEqual({ turnId: "Weather-turn" });
  await expect(stop).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stop Research" })).toBeVisible();
});

test("the room follows a reply that arrives while it still scrolls to the message", async ({ page }) => {
  const members = ["Weather", "Research"].map((name) => ({ id: name, name, sessionId: name, status: "idle" }));
  const line = (seq: number, kind: string, text: string) => ({ seq, id: `m${seq}`, kind, text, authorId: null, authorName: "You" });
  const messages = Array.from({ length: 30 }, (_, at) => line(at, "user", `message ${at}`));
  const room = { id: "long", title: "Long", members, lastMessage: null, approvals: [], subagents: [] };
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [room] } }));
  await page.route("**/v1/rooms/long", (route) => route.fulfill({ json: { room: { ...room, messages } } }));
  await openApp(page, "/?demo&agentd");
  await page.locator('[data-room="long"]').click();
  await expect(page.getByText("message 29")).toBeInViewport();
  // The first scroll event of a glide comes far from the end.
  await page.evaluate(() => {
    const scroller = document.getElementById("chat-scroll")!;
    const scrollTo = scroller.scrollTo.bind(scroller) as (options: ScrollToOptions) => void;
    scroller.scrollTo = ((options: ScrollToOptions) => scrollTo(options.behavior === "smooth" ? { top: scroller.scrollTop + 1, behavior: "instant" } : options)) as typeof scroller.scrollTo;
  });
  messages.push(line(30, "user", Array.from({ length: 12 }, () => "a long message").join("\n")));
  await expect(page.locator('[data-id="m30"]')).toBeAttached();
  await page.evaluate(() => delete (document.getElementById("chat-scroll") as { scrollTo?: unknown }).scrollTo);
  messages.push(line(31, "note", "Weather asked you a question."));
  await expect(page.getByText("Weather asked you a question.")).toBeInViewport();
  await page.locator("#chat-scroll").hover();
  await page.mouse.wheel(0, -600);
  await expect(page.getByText("Weather asked you a question.")).not.toBeInViewport();
  messages.push(line(32, "note", "Research is done."));
  await expect(page.getByText("Research is done.")).toBeAttached();
  await expect(page.getByText("Research is done.")).not.toBeInViewport();
});

test("room drafts survive reload, duplicate Bot names have separate mentions and Find searches the open room", async ({ page }) => {
  const members = ["alpha", "beta"].map((id) => ({ id, name: "Atlas", sessionId: id, status: "idle" }));
  const rooms = ["morning", "evening"].map((id) => ({ id, title: id, members, lastMessage: null, approvals: [], subagents: [] }));
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms } }));
  for (const room of rooms) {
    const messages = [{ id: "one", kind: "user", text: "forecast and forecast" }];
    await page.route("**/v1/rooms/" + room.id, (route) => route.fulfill({ json: { room: { ...room, messages } } }));
  }
  await openApp(page, "/?demo&agentd");
  const morning = page.locator('[data-room="morning"]');
  const evening = page.locator('[data-room="evening"]');
  const input = page.getByRole("textbox", { name: "Message the room" });
  await morning.click();
  await input.fill("@Atl");
  await page.getByRole("option", { name: /Atlas.*beta/ }).click();
  await expect(input).toHaveValue("@beta ");
  await evening.click();
  await input.fill("Rain ☂");
  await page.reload();
  await evening.click();
  await expect(input).toHaveValue("Rain ☂");
  await morning.click();
  await expect(input).toHaveValue("@beta ");
  await input.press("Control+f");
  const find = page.locator("#find-input");
  await find.fill("forecast");
  await expect(page.locator("#find-count")).toHaveText("1/2");
  await find.press("Enter");
  await expect(page.locator("#find-count")).toHaveText("2/2");
  await find.press("Shift+Enter");
  await expect(page.locator("#find-count")).toHaveText("1/2");
  await find.fill("unmatched");
  await expect(page.locator("#find-count")).toHaveText("No matches");
  await find.press("Escape");
  await expect(input).toBeFocused();
  await input.press("Control+f");
  await evening.click();
  await expect(find).toBeHidden();
});

async function openReviewRoom(page: Page, names: string[]) {
  const members = names.map((name, index) => ({ id: "bot-" + index, name, sessionId: String(index), status: "idle" }));
  const messages = [{ id: "one", kind: "user", text: "@bot-0 May I get the report?" }];
  const room = { id: "review", title: "Review", members, messages, replyMode: "everyone", speakerId: null, lastMessage: null, approvals: [], subagents: [] };
  await page.route("**/v1/rooms", (route) => route.fulfill({ json: { rooms: [room] } }));
  await page.route("**/v1/rooms/review", (route) => route.fulfill({ json: { room } }));
  await page.route("**/v1/rooms/review/messages", (route) => route.fulfill({ json: { result: "posted" } }));
  await openApp(page, "/?demo&agentd");
  await page.locator('[data-room="review"]').click();
  return room;
}

test("a selected Alex stays selected even before the word May", async ({ page }) => {
  await openReviewRoom(page, ["Alex", "Alex May"]);
  const input = page.locator("#composer-input");
  await input.fill("@Al");
  await page.locator("#mention-bot-0").click();
  await input.pressSequentially("May I get the report?");
  const sent = page.waitForRequest("**/v1/rooms/review/messages");
  await input.press("Enter");
  expect((await sent).postDataJSON().text).toBe("@bot-0 May I get the report?");
});

test("the speaker menu distinguishes bots with identical names", async ({ page }) => {
  await openReviewRoom(page, ["Atlas", "Atlas"]);
  await page.getByRole("button", { name: "Room menu, Review" }).click();
  await page.getByRole("menuitem", { name: "Who replies" }).hover();
  await page.getByRole("menuitem", { name: "Speaker" }).hover();
  for (const id of ["bot-0", "bot-1"]) await expect(page.getByRole("menuitemradio", { name: new RegExp("Atlas.*" + id) })).toBeVisible();
});

test("room Find spans an inline mention and highlights the whole phrase", async ({ page }) => {
  await openReviewRoom(page, ["Alex", "Alex May"]);
  await page.locator("#composer-input").press("Control+f");
  const text = "@Alex May I get the report?";
  await expect(page.locator(".from-user .bubble")).toHaveText(text);
  for (const start of [0, 1, 4]) {
    for (const end of [5, 7, text.length]) {
      const query = text.slice(start, end);
      await page.locator("#find-input").fill(query);
      await expect(page.locator("#find-count")).toHaveText("1/1");
      await expect.poll(() => page.evaluate(() => String(Array.from(CSS.highlights.get("find-current") ?? [])[0]))).toBe(query);
    }
  }
});

test("a removed mention stops sending after reload and leaves the draft editable", async ({ page }) => {
  const room = await openReviewRoom(page, ["Alex", "Sara", "June"]);
  const input = page.locator("#composer-input");
  const sent: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/review/messages")) sent.push(req.postDataJSON().text);
  });
  await input.fill("@Al");
  await page.locator("#mention-bot-0").click();
  await input.pressSequentially("please review");
  room.members.shift();
  await page.reload();
  await page.locator('[data-room="review"]').click();
  await expect(input).toHaveValue("@Alex please review");
  await input.press("Enter");
  await expect(page.getByText(/no longer in this room/).first()).toBeVisible();
  await expect(input).toHaveValue("@Alex please review");
  expect(sent).toEqual([]);
  await input.fill("@Sa");
  await page.locator("#mention-bot-1").click();
  await input.pressSequentially("please review");
  await input.press("Enter");
  await expect.poll(() => sent).toEqual(["@bot-1 please review"]);
});

test("editing before two picks keeps both IDs, editing a name removes its binding", async ({ page }) => {
  await openReviewRoom(page, ["Alex", "Sara", "June"]);
  const input = page.locator("#composer-input");
  await input.fill("@Al");
  await page.locator("#mention-bot-0").click();
  await input.pressSequentially("and @Sa");
  await page.locator("#mention-bot-1").click();
  await input.press("Home");
  await input.pressSequentially("Hello ");
  await expect(input).toHaveValue("Hello @Alex and @Sara ");
  await page.reload();
  await page.locator('[data-room="review"]').click();
  await expect(input).toHaveValue("Hello @Alex and @Sara ");
  await input.fill("Hello @June and @Sara ");
  const sent = page.waitForRequest("**/v1/rooms/review/messages");
  await input.press("Enter");
  expect((await sent).postDataJSON().text).toBe("Hello @June and @bot-1");
});

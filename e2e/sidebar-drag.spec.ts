import { expect, test, type Locator, type Page } from "@playwright/test";
import { openApp } from "./helpers";

interface Room { id: string; title: string; members: string[]; speakerId: string | null }

/** An agentd that only knows rooms. The page is the real one. */
async function fakeRooms(page: Page, rooms: Room[] = []) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const view = ({ members, ...room }: Room) => ({
    ...room, createdAt: "2026-12-01T00:00:00.000Z", lastMessage: null, messages: [], approvals: [], subagents: [], gathers: [],
    members: members.map((id) => ({ id, name: id, sessionId: `${room.id}-${id}`, status: "idle", runs: [] })),
  });
  await page.route("**/v1/rooms**", async (route) => {
    const request = route.request();
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[3] ?? "");
    const body = request.method() === "GET" ? null : request.postDataJSON();
    if (body) calls.push({ method: request.method(), path: new URL(request.url()).pathname, body });
    if (request.method() === "POST") {
      const room = { id: `made-${rooms.length + 1}`, title: body.title, members: body.members, speakerId: null };
      rooms.push(room);
      return route.fulfill({ status: 201, json: { room: view(room) } });
    }
    const room = rooms.find((each) => each.id === id);
    if (!id) return route.fulfill({ json: { rooms: rooms.map(view) } });
    if (!room) return route.fulfill({ status: 404, json: { error: "there is no such room" } });
    if (request.method() === "PATCH") {
      if (body.members) room.members = body.members;
      if (body.title) room.title = body.title;
      if (body.speaker !== undefined) room.speakerId = body.speaker;
    }
    return route.fulfill({ json: { room: view(room) } });
  });
  return calls;
}

const bot = (page: Page, id: string) => page.locator(`#sidebar [data-bot="${id}"]`);
const roomCard = (page: Page, id: string) => page.locator(`#roster [data-room="${id}"]`);
const section = (page: Page, name: string) => page.locator(`#roster [data-section="${name}"]`);
/** What the list shows from top to bottom. */
const order = (page: Page) =>
  page.locator("#roster").evaluate((roster) => [...roster.children].flatMap((el) => {
    const { bot, room, section } = (el as HTMLElement).dataset;
    return bot ?? (room ? `#${room}` : section !== undefined ? `[${section || "Ungrouped"}]` : []);
  }));

async function pointIn(target: Locator, part: number) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("nothing to point at");
  return [box.x + box.width / 2, box.y + box.height * part] as const;
}
/** Presses, moves in steps like a hand, and holds. */
async function hold(page: Page, from: Locator, to: Locator, part: number) {
  await page.mouse.move(...(await pointIn(from, 0.5)));
  await page.mouse.down();
  await page.mouse.move(...(await pointIn(to, part)), { steps: 12 });
}
async function drag(page: Page, from: Locator, to: Locator, part = 0.5) {
  await hold(page, from, to, part);
  await page.mouse.up();
}
async function emptySpace(page: Page) {
  const box = await page.locator(".sidebar-scroll").boundingBox();
  const last = await page.locator("#roster").boundingBox();
  if (!box || !last) throw new Error("no sidebar");
  await page.mouse.click(box.x + 40, Math.min(box.y + box.height - 6, last.y + last.height + 60), { button: "right" });
}
const pick = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true }).or(page.getByRole("menuitemradio", { name, exact: true })).click();
async function createSection(page: Page, name: string) {
  await emptySpace(page);
  await pick(page, "Create section");
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(section(page, name)).toBeVisible();
}

const tall = { width: 1280, height: 1500 };
const rowsOf = async (page: Page) => (await order(page)).filter((each) => !each.startsWith("[") && !each.startsWith("#"));

test.describe("with room for every card", () => {
  test.use({ viewport: tall });

  test("a Bot dropped on a Bot asks first, then makes a room with a name you can change", async ({ page }) => {
    const calls = await fakeRooms(page);
    await openApp(page, "/?demo&agentd");
    await expect(page.locator('[data-action="new-room"]')).toHaveCount(0);
    const [one, two] = await rowsOf(page);
    const names = await Promise.all([one!, two!].map((id) => bot(page, id).locator(".row-name").innerText()));

    await hold(page, bot(page, two!), bot(page, one!), 0.5);
    await expect(bot(page, one!)).toHaveAttribute("data-drop", "");
    await expect(page.locator(".drop-line")).toBeHidden();
    await page.mouse.up();
    const popup = page.getByRole("dialog", { name: `Create a room with ${names[1]} and ${names[0]}?` });
    await popup.getByRole("button", { name: "Cancel" }).click();
    await expect(popup).toHaveCount(0);
    expect(calls).toEqual([]);

    await drag(page, bot(page, two!), bot(page, one!));
    const name = popup.getByRole("textbox", { name: "Room name" });
    await expect(name).toHaveValue(`${names[1]} & ${names[0]}`);
    await expect(name).toBeFocused();
    await name.fill("Trip");
    await popup.getByRole("button", { name: "Create new room" }).click();
    await expect(page.locator(".room-pane .identity-name")).toHaveText("Trip");
    await expect(page.locator("#sidebar [aria-current]")).toHaveAttribute("data-room", "made-1");
    expect(calls).toEqual([{ method: "POST", path: "/v1/rooms", body: { title: "Trip", members: [one, two] } }]);
    expect((await order(page)).slice(0, 3)).toEqual([one, "#made-1", two]);

    await drag(page, bot(page, two!), bot(page, one!));
    await popup.getByRole("button", { name: "Open existing room" }).click();
    await expect(popup).toHaveCount(0);
    expect(calls).toHaveLength(1);

    const pin = page.locator("#pinned .row").first();
    await pin.click();
    await expect(pin).toHaveAttribute("aria-current", "true");
    await roomCard(page, "made-1").click();
    await expect(page.locator("#sidebar [aria-current]")).toHaveAttribute("data-room", "made-1");
  });

  test("a Bot dropped on a room asks first, then joins it and keeps its own chat", async ({ page }) => {
    const calls = await fakeRooms(page, [{ id: "trip", title: "Trip", members: ["marlow", "quill"], speakerId: null }]);
    await openApp(page, "/?demo&agentd");
    await expect(roomCard(page, "trip")).toBeVisible();
    const id = (await rowsOf(page)).find((each) => !["marlow", "quill"].includes(each))!;
    const before = await order(page);
    const name = await bot(page, id).locator(".row-name").innerText();
    await drag(page, bot(page, id), roomCard(page, "trip"));
    const popup = page.getByRole("dialog", { name: `Add ${name} to Trip?` });
    await expect(popup).toContainText("last 40 messages");
    await popup.getByRole("button", { name: "Add to room" }).click();
    await expect.poll(() => calls).toEqual([{ method: "PATCH", path: "/v1/rooms/trip", body: { members: ["marlow", "quill", id] } }]);
    expect(await order(page)).toEqual(before);
    await expect(popup).toHaveCount(0);

    await drag(page, bot(page, id), roomCard(page, "trip"));
    await expect(page.locator(".toast")).toHaveText(`${name} is already in Trip`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(calls).toHaveLength(1);
  });

  test("a Bot dropped between cards moves there at once, and Escape cancels", async ({ page }) => {
    await fakeRooms(page);
    await openApp(page, "/?demo&agentd");
    const [one, two, three, ...rest] = await rowsOf(page);
    await hold(page, bot(page, one!), bot(page, three!), 0.95);
    await expect(page.locator(".drop-line")).toBeVisible();
    await expect(page.locator("[data-drop]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(".drag-ghost, .drop-line")).toHaveCount(0);
    await page.mouse.up();
    expect(await rowsOf(page)).toEqual([one, two, three, ...rest]);

    await drag(page, bot(page, one!), bot(page, three!), 0.95);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await rowsOf(page)).toEqual([two, three, one, ...rest]);
    await drag(page, bot(page, one!), bot(page, two!), 0.05);
    expect(await rowsOf(page)).toEqual([one, two, three, ...rest]);
    await drag(page, bot(page, three!), bot(page, one!), 0.95);
    await page.reload();
    await expect(bot(page, one!)).toBeVisible();
    expect(await rowsOf(page)).toEqual([one, three, two, ...rest]);
  });

  test("a click still opens the chat, also after a drag back to the start", async ({ page }) => {
    await fakeRooms(page);
    await openApp(page, "/?demo&agentd");
    const [one, two] = await rowsOf(page);
    await bot(page, one!).click();
    await expect(bot(page, one!)).toHaveAttribute("aria-current", "true");
    await page.mouse.move(...(await pointIn(bot(page, two!), 0.5)));
    await page.mouse.down();
    await page.mouse.move(...(await pointIn(bot(page, two!), 1.4)), { steps: 5 });
    await page.mouse.move(...(await pointIn(bot(page, two!), 0.5)), { steps: 5 });
    await page.mouse.up();
    await expect(bot(page, one!)).toHaveAttribute("aria-current", "true");
  });

  test("sections start empty, take Bots and rooms, fold, move and give everything back", async ({ page }) => {
    await fakeRooms(page, [{ id: "trip", title: "Trip", members: ["marlow", "quill"], speakerId: null }]);
    await openApp(page, "/?demo&agentd");
    await expect(roomCard(page, "trip")).toBeVisible();
    const plain = await order(page);
    expect(plain.at(-1)).toBe("#trip");
    await expect(page.locator(".roster-section")).toHaveCount(0);

    await createSection(page, "Work");
    expect(await order(page)).toEqual(["[Work]", "[Ungrouped]", ...plain]);
    await createSection(page, "Rooms");
    expect(await order(page)).toEqual(["[Work]", "[Rooms]", "[Ungrouped]", ...plain]);

    const [one, two] = plain;
    await drag(page, bot(page, one!), section(page, "Work"));
    await drag(page, roomCard(page, "trip"), section(page, "Rooms"));
    const others = plain.slice(1, -1);
    expect(await order(page)).toEqual(["[Work]", one, "[Rooms]", "#trip", "[Ungrouped]", ...others]);
    // A room dropped on the middle of a card goes next to it, because a room cannot join anything.
    await drag(page, roomCard(page, "trip"), bot(page, one!), 0.4);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await order(page)).toEqual(["[Work]", "#trip", one, "[Rooms]", "[Ungrouped]", ...others]);

    await section(page, "Work").getByRole("button").click();
    // The open chat keeps its row in a folded section.
    expect(await order(page)).toEqual(["[Work]", one, "[Rooms]", "[Ungrouped]", ...others]);
    await page.reload();
    await expect(section(page, "Work")).toBeVisible();
    expect(await order(page)).toEqual(["[Work]", one, "[Rooms]", "[Ungrouped]", ...others]);
    await drag(page, bot(page, two!), section(page, "Work"));
    await section(page, "Work").getByRole("button").click();
    expect((await order(page)).slice(0, 4)).toEqual(["[Work]", two, "#trip", one]);

    await section(page, "Work").click({ button: "right" });
    await expect(page.getByRole("menuitem")).toHaveText(["Rename", "Move up", "Move down", "Delete", "Create section"]);
    await pick(page, "Move down");
    expect((await order(page)).slice(0, 2)).toEqual(["[Rooms]", "[Work]"]);
    await section(page, "Work").click({ button: "right" });
    await pick(page, "Rename");
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("rooms");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toHaveText("There is already a section called Rooms.");
    await name.fill("Deep work");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(section(page, "Deep work")).toBeVisible();
    expect((await order(page)).slice(0, 5)).toEqual(["[Rooms]", "[Deep work]", two, "#trip", one]);

    await section(page, "").click({ button: "right" });
    await expect(page.getByRole("menuitem")).toHaveText(["Create room", "Create section"]);
    await page.keyboard.press("Escape");
    for (const each of ["Deep work", "Rooms"]) {
      await section(page, each).click({ button: "right" });
      await pick(page, "Delete");
      await page.getByRole("dialog", { name: `Delete ${each}?` }).getByRole("button", { name: "Delete" }).click();
      await expect(section(page, each)).toHaveCount(0);
    }
    await expect(page.locator(".roster-section")).toHaveCount(0);
    expect((await order(page)).toSorted()).toEqual(plain.toSorted());
  });

  test("a pinned Bot stays pinned when it moves to a section, and goes there after Unpin", async ({ page }) => {
    await fakeRooms(page);
    await openApp(page, "/?demo&agentd");
    const [one] = await rowsOf(page);
    await createSection(page, "Work");
    await bot(page, one!).click({ button: "right" });
    await pick(page, "Pin");
    const pinned = page.locator(`#pinned [data-bot="${one}"]`);
    await expect(pinned).toBeVisible();
    await drag(page, pinned, section(page, "Work"));
    await expect(page.locator(".toast")).toContainText("stays pinned");
    await expect(pinned).toBeVisible();
    expect((await order(page)).slice(0, 2)).toEqual(["[Work]", "[Ungrouped]"]);
    await pinned.click({ button: "right" });
    await pick(page, "Unpin");
    await expect(pinned).toHaveCount(0);
    expect((await order(page)).slice(0, 2)).toEqual(["[Work]", one]);
  });

  test("a pinned Bot makes rooms and stays at the top", async ({ page }) => {
    await fakeRooms(page);
    await openApp(page, "/?demo&agentd");
    const pinned = page.locator("#pinned .row").first();
    const [one] = await rowsOf(page);
    const before = await order(page);
    await hold(page, pinned, bot(page, one!), 0.02);
    await expect(page.locator(".drop-line")).toBeHidden();
    await page.mouse.up();
    expect(await order(page)).toEqual(before);
    await drag(page, pinned, bot(page, one!));
    await expect(page.getByRole("dialog", { name: /^Create a room with/ })).toBeVisible();
    await expect(pinned).toBeVisible();
  });

  test("the last Bot in sight cannot be archived or deleted, and a disabled item opens no submenu", async ({ page }) => {
    await fakeRooms(page);
    await openApp(page, "/?demo&agentd");
    const shown = page.locator("#pinned [data-bot], #roster [data-bot]");
    const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
    await shown.last().click({ button: "right" });
    await item("Create room with").hover();
    await expect(page.locator(".menu")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.locator(".menu")).toHaveCount(0);
    for (let left = await shown.count() - 1; left > 0; left--) {
      await shown.last().click({ button: "right" });
      await item("Archive").click();
      await expect(shown).toHaveCount(left);
    }
    await shown.click({ button: "right" });
    await expect(item("Archive")).toBeDisabled();
    await expect(item("Delete")).toBeDisabled();
    await expect(item("Unpin")).toBeEnabled();
    await item("Create room with").hover({ force: true });
    await expect(page.locator(".menu")).toHaveCount(1);
  });

  test("the keyboard does all of it", async ({ page }) => {
    await fakeRooms(page, [{ id: "trip", title: "Trip", members: ["marlow", "quill"], speakerId: null }]);
    await openApp(page, "/?demo&agentd");
    await expect(roomCard(page, "trip")).toBeVisible();
    const plain = await order(page);
    const choose = async (...labels: string[]) => {
      await page.keyboard.press("ContextMenu");
      for (const [at, label] of labels.entries()) {
        const item = page.getByRole("menuitem", { name: label, exact: true }).or(page.getByRole("menuitemradio", { name: label, exact: true }));
        await expect(item).toBeVisible();
        for (let press = 0; press < 30 && !(await item.evaluate((el) => el === document.activeElement)); press++) await page.keyboard.press("ArrowDown");
        await page.keyboard.press(at < labels.length - 1 ? "ArrowRight" : "Enter");
      }
    };
    // A folded section keeps the row of the open chat, and this test folds the section of the first Bot.
    await bot(page, plain[2]!).click();
    await bot(page, plain[0]!).focus();
    await choose("Move down");
    expect((await order(page)).slice(0, 2)).toEqual([plain[1], plain[0]]);
    await bot(page, plain[0]!).focus();
    await choose("Move to new section");
    await page.keyboard.type("Work");
    await page.keyboard.press("Enter");
    await expect(section(page, "Work")).toBeVisible();
    expect((await order(page)).slice(0, 2)).toEqual(["[Work]", plain[0]]);
    await roomCard(page, "trip").focus();
    await choose("Move to section", "Work");
    expect((await order(page)).slice(0, 3)).toEqual(["[Work]", plain[0], "#trip"]);
    await bot(page, plain[0]!).focus();
    await page.keyboard.press("ArrowUp");
    await expect(section(page, "Work").getByRole("button")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(bot(page, plain[0]!)).toHaveCount(0);
    await page.keyboard.press("Enter");
    await bot(page, plain[0]!).focus();
    await choose("Add to room", "Trip");
    await expect(page.getByRole("dialog", { name: /to Trip\?$/ }).or(page.locator(".toast", { hasText: "already in Trip" }))).toBeVisible();
  });
});

test("a drag near the edge scrolls the list", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await fakeRooms(page);
  await openApp(page, "/?demo&agentd");
  const scroller = page.locator(".sidebar-scroll");
  const [one] = await rowsOf(page);
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(...(await pointIn(bot(page, one!), 0.5)));
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height - 10, { steps: 8 });
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true);
  await page.mouse.up();
  expect((await rowsOf(page)).indexOf(one!)).toBeGreaterThan(1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { moveInList } from "../src/ui/focus.ts";

for (const compact of [true, false]) {
  test(`sidebar arrows cross group boundaries in the ${compact ? "compact" : "expanded"} layout`, (t) => {
    let focused;
    class Button {
      constructor(heading = false) { this.hidden = heading && compact; }
      matches(selector) { return selector.startsWith("#sidebar "); }
      closest() { return { querySelectorAll: () => buttons }; }
      checkVisibility(options) { return !this.hidden || !options?.visibilityProperty; }
      focus() { if (!this.hidden) focused = this; }
    }
    const before = globalThis.HTMLElement;
    globalThis.HTMLElement = Button;
    t.after(() => { globalThis.HTMLElement = before; });
    const buttons = [new Button(true), new Button(), new Button(true), new Button()];
    const [, a, heading, b] = buttons;
    focused = a;
    function arrow(key, next) {
      assert.equal(moveInList({ key, target: focused }), true);
      assert.equal(focused, next);
    }
    if (!compact) arrow("ArrowDown", heading);
    arrow("ArrowDown", b);
    if (!compact) arrow("ArrowUp", heading);
    arrow("ArrowUp", a);
  });
}

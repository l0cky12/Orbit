(function () {
  const { icon, escape } = Skydocked;
  const host = () => [...document.querySelectorAll("dialog[open]")].at(-1) || document.getElementById("overlays");
  const EDGE = 8;
  let stack = [];

  const itemHtml = (item, i) =>
    item === "-"
      ? '<hr role="separator">'
      : item.html
        ? item.html
        : `<button class="menu-item${item.danger ? " is-danger" : ""}" role="${"checked" in item ? "menuitemradio" : "menuitem"}" tabindex="-1" data-index="${i}"
            ${"checked" in item ? `aria-checked="${Boolean(item.checked)}"` : ""}${item.sub ? ' aria-haspopup="menu"' : ""}${item.disabled ? " disabled" : ""}>
            ${item.icon ? icon(item.icon, 18) : ""}<span>${escape(item.label)}</span>
            ${item.value ? `<small>${escape(item.value)}</small>` : ""}${item.sub ? icon("chevronRight", 13) : item.checked ? icon("check", 14) : ""}</button>`;

  function place(el, anchor, side, frame) {
    const box = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
    const { offsetWidth: w, offsetHeight: h } = el;
    let left = side === "right" ? box.right + 2 : side === "end" ? box.right - w : (frame?.getBoundingClientRect() || box).left;
    let top = side === "right" ? box.top - 6 : side === "above" ? box.top - h - 5 : box.bottom + (anchor.getBoundingClientRect ? 4 : 0);
    if (side === "right" && left + w > innerWidth - EDGE) left = box.left - w - 2;
    if (side !== "above" && side !== "right" && top + h > innerHeight - EDGE) top = Math.max(EDGE, (side === "end" || anchor.getBoundingClientRect ? box.top - h - 4 : box.top - h));
    left = Math.max(EDGE, Math.min(left, innerWidth - w - EDGE));
    top = Math.max(EDGE, Math.min(top, innerHeight - h - EDGE));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.transformOrigin = `${side === "end" ? "right" : "left"} ${top < box.top ? "bottom" : "top"}`;
  }

  function closeFrom(level) {
    for (const entry of stack.splice(level)) {
      entry.el.remove();
      if (entry.anchor.setAttribute) entry.anchor.removeAttribute("aria-expanded");
      entry.onClose?.();
    }
  }
  Skydocked.closeMenus = function (restoreFocus) {
    const first = stack[0];
    closeFrom(0);
    if (restoreFocus) first?.returnTo?.focus?.({ preventScroll: true });
  };
  Skydocked.menuOpen = () => stack.length > 0;

  Skydocked.menu = function (anchor, items, options = {}) {
    const level = options.level || 0;
    if (level === 0 && stack[0]?.anchor === anchor) return Skydocked.closeMenus(true);
    closeFrom(level);
    const el = Skydocked.build(`<div class="menu ${options.className || ""}" role="menu">${items.map(itemHtml).join("")}</div>`);
    if (options.width) el.style.width = `${options.width}px`;
    host().append(el);
    /* A running entrance transform makes a dialog the containing block of its fixed menus, and moves the anchor. */
    anchor.closest?.(".dialog, .menu")?.getAnimations().forEach((animation) => animation.finish());
    place(el, anchor, options.side, options.frame);
    if (anchor.setAttribute) anchor.setAttribute("aria-expanded", "true");
    stack.push({ el, anchor, items, onClose: options.onClose, returnTo: anchor.focus ? anchor : document.activeElement });

    const activate = (button, viaKeyboard) => {
      const item = items[Number(button.dataset.index)];
      if (item.sub) {
        Skydocked.menu(button, item.sub, { level: level + 1, side: "right" });
        if (viaKeyboard) move(stack.at(-1).el, 0);
        return;
      }
      Skydocked.closeMenus(true);
      item.run?.();
    };
    el.addEventListener("click", (e) => {
      const button = e.target.closest(".menu-item");
      if (button) activate(button);
    });
    el.addEventListener("pointerover", (e) => {
      const button = e.target.closest(".menu-item");
      if (!button || button === document.activeElement) return;
      button.focus({ preventScroll: true });
      if (items[Number(button.dataset.index)]?.sub) activate(button);
      else closeFrom(level + 1);
    });
    el.addEventListener("keydown", (e) => {
      const buttons = [...el.querySelectorAll("button:not(:disabled)")];
      const at = buttons.indexOf(document.activeElement);
      const steps = { ArrowDown: 1, ArrowUp: -1 };
      if (e.target.matches("input") && !steps[e.key] && e.key !== "Escape") return e.stopPropagation();
      if (steps[e.key]) move(el, at < 0 ? (steps[e.key] > 0 ? 0 : -1) : at + steps[e.key]);
      else if (e.key === "Home") move(el, 0);
      else if (e.key === "End") move(el, -1);
      else if (e.key === "ArrowRight" && document.activeElement.getAttribute("aria-haspopup")) activate(document.activeElement, true);
      else if (e.key === "ArrowLeft" && level > 0) {
        const { anchor: parent } = stack[level];
        closeFrom(level);
        parent.focus();
      } else if (e.key === "Escape") Skydocked.closeMenus(true);
      else if (e.key === "Tab") Skydocked.closeMenus(true);
      else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== " ") {
        const next = [...buttons.slice(at + 1), ...buttons].find((b) => b.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
        next?.focus();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
    if (options.focus !== false) (el.querySelector("input") || el).focus?.();
    if (!el.contains(document.activeElement)) {
      el.tabIndex = -1;
      if (options.focus !== false) el.focus({ preventScroll: true });
    }
    return el;
  };
  function move(el, index) {
    const buttons = [...el.querySelectorAll("button:not(:disabled)")];
    buttons.at(((index % buttons.length) + buttons.length) % buttons.length)?.focus();
  }
  document.addEventListener("pointerdown", (e) => {
    if (!stack.length || e.target.closest(".menu") || stack[0].anchor === e.target || stack[0].anchor.contains?.(e.target)) return;
    Skydocked.closeMenus();
  }, true);
  addEventListener("resize", () => Skydocked.closeMenus());
  addEventListener("blur", () => !Skydocked.frozen && Skydocked.closeMenus());

  Skydocked.dialog = function ({ className = "", title, label, html, onOpen, onClose }) {
    Skydocked.closeMenus();
    const el = Skydocked.build(`<dialog class="dialog ${className}" aria-label="${escape(label || title || "")}">
      ${title ? `<header class="dialog-head"><h2>${escape(title)}</h2></header>` : ""}${html}
      <button class="dialog-close" data-action="close-dialog" aria-label="Close">${icon("close", 18)}</button></dialog>`);
    document.getElementById("overlays").append(el);
    let from = null;
    el.addEventListener("pointerdown", (e) => (from = e.target));
    el.addEventListener("click", (e) => e.target === el && from === el && el.close());
    el.addEventListener("close", () => {
      onClose?.();
      if (Skydocked.frozen) return el.remove();
      el.classList.add("is-closing");
      setTimeout(() => el.remove(), 160);
    });
    el.showModal();
    onOpen?.(el);
    return el;
  };
  Skydocked.closeDialog = () => [...document.querySelectorAll("dialog[open]")].at(-1)?.close();

  let toastTimer = 0;
  Skydocked.toast = function (text) {
    document.querySelector(".toast")?.remove();
    const el = Skydocked.build(`<div class="toast">${escape(text)}</div>`);
    host().append(el);
    Skydocked.announce(text);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), 2600);
  };
})();

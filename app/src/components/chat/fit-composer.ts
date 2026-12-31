const MAX_HEIGHT = 176;
const ONE_LINE = 30;

export function fitComposer() {
  const input = document.getElementById("composer-input");
  if (input) {
    input.style.height = "auto";
    const height = input.scrollHeight;
    input.style.height = `${Math.min(height, MAX_HEIGHT)}px`;
    input.closest(".composer")?.classList.toggle("is-tall", height > ONE_LINE);
  }
  const dock = document.getElementById("dock");
  if (!dock) return;
  const css = getComputedStyle(document.documentElement);
  const size = (name: string) => parseFloat(css.getPropertyValue(name));
  const rest = size("--composer-height") + size("--composer-bottom");
  if (dock.closest(".bot-chat")) document.body.style.setProperty("--bot-dock-height", `${dock.offsetHeight}px`);
  document.getElementById("chat")?.style.setProperty("--dock-grow", `${dock.offsetHeight - rest}px`);
}

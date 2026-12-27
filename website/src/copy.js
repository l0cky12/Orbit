let resetActive;

export function enableCopyButtons() {
  for (const button of document.querySelectorAll(".command button[data-copy][hidden]")) {
    const command = button.closest(".command");
    const code = command.querySelector("pre code");
    const status = command.querySelector('[role="status"]');
    const label = button.querySelector("span");

    button.addEventListener("click", async () => {
      resetActive?.();
      let timer;
      function reset() {
        clearTimeout(timer);
        delete button.dataset.state;
        label.textContent = "Copy";
        status.textContent = "";
        resetActive = undefined;
      }
      resetActive = reset;

      try {
        await navigator.clipboard.writeText(code.textContent);
      } catch {
        if (resetActive !== reset) return;
        window.getSelection().selectAllChildren(code);
        button.dataset.state = "manual";
        status.textContent = "Commands selected. Press Ctrl+C or choose Copy.";
        timer = setTimeout(reset, 6000);
        return;
      }

      if (resetActive !== reset) return;
      button.dataset.state = "copied";
      label.textContent = "Copied";
      status.textContent = "Commands copied.";
      timer = setTimeout(reset, 2000);
    });
    button.hidden = false;
  }
}

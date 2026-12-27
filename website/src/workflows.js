export function enableWorkflows() {
  const workflows = document.querySelector(".workflows");
  const buttons = workflows.querySelectorAll("h3 button");
  const audio = workflows.querySelector("audio");
  workflows.classList.add("ready");
  let stacked = false;
  let active = buttons[0];

  function select(button) {
    if (button !== active) audio.pause();
    active = button;
    for (const item of buttons) {
      const expanded = item === button;
      item.setAttribute("aria-expanded", String(expanded));
      item.setAttribute("aria-disabled", String(expanded && !stacked));
      for (const id of item.getAttribute("aria-controls").split(" ")) {
        document.getElementById(id).hidden = !expanded;
      }
    }
  }

  buttons.forEach((button, index) => {
    button.disabled = false;
    button.addEventListener("keydown", event => {
      const destination = {
        ArrowUp: (index + buttons.length - 1) % buttons.length,
        ArrowDown: (index + 1) % buttons.length,
        Home: 0,
        End: buttons.length - 1,
      }[event.key];
      if (destination === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      buttons[destination].focus();
    });
    button.addEventListener("click", () => {
      if (active === button && !stacked) return;
      select(active === button ? null : button);
      if (stacked && button.getBoundingClientRect().top < 0) {
        button.scrollIntoView({ block: "start" });
      }
    });
  });
  // Read after layout, including the initial render. Text zoom can change the
  // container layout even when the viewport stays the same size.
  new ResizeObserver(() => {
    const next = getComputedStyle(workflows).display === "block";
    if (next === stacked) return;
    stacked = next;
    select(active ?? buttons[0]);
  }).observe(workflows);
  select(active);
  document.getElementById("work-instructions").hidden = false;
  enableApproval();
  enableVoice(audio);
}

function enableApproval() {
  const request = document.querySelector(".approval");
  const actions = request.querySelector(".decisions");
  const receipt = document.querySelector(".receipt");
  const reset = receipt.querySelector("button");

  for (const choice of actions.querySelectorAll("button")) {
    choice.addEventListener("click", () => {
      receipt.querySelector("p").textContent = choice.value === "allow"
        ? "Allowed. Sprocket would run the tests in the sandbox."
        : "Denied. Sprocket wouldn’t run the tests.";
      request.hidden = true;
      receipt.hidden = false;
      reset.focus({ preventScroll: true });
    });
  }
  actions.hidden = false;

  reset.addEventListener("click", () => {
    receipt.hidden = true;
    request.hidden = false;
    actions.querySelector("button").focus({ preventScroll: true });
  });
}

function enableVoice(audio) {
  const player = document.querySelector(".playback");
  const label = player.querySelector("span");
  const note = document.querySelector("#voice-demo .demo-note");
  const caption = note.textContent;

  function update() {
    const playing = !audio.paused && !audio.error && !audio.ended;
    player.classList.toggle("playing", playing);
    label.textContent = playing ? "Pause reply" : "Play reply";
  }

  function unavailable() {
    note.textContent = "Couldn’t play this sample. Try again or read the reply above.";
    update();
  }

  audio.addEventListener("play", update);
  audio.addEventListener("pause", update);
  audio.addEventListener("error", unavailable);
  audio.addEventListener("timeupdate", () => {
    if (!audio.duration) return;
    const progress = audio.ended ? 0 : audio.currentTime / audio.duration;
    player.style.setProperty("--remaining", `${(1 - progress) * 100}%`);
  });
  player.addEventListener("click", async () => {
    if (!audio.paused && !audio.error) {
      audio.pause();
      return;
    }
    if (audio.error) audio.load();
    note.textContent = caption;
    try {
      await audio.play();
    } catch (error) {
      if (error.name !== "AbortError") unavailable();
    }
  });
  audio.controls = false;
  player.hidden = false;
}

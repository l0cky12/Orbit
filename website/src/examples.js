export function enableExamples() {
  const screen = document.querySelector(".screen");
  let image = screen.querySelector("img");
  const layouts = screen.querySelectorAll("source");
  const fallback = screen.querySelector(".unavailable");
  const enlarge = document.getElementById("enlarge");
  const choices = document.querySelector(".choices");
  const buttons = choices.querySelectorAll("button");
  const status = document.querySelector(".sample-status");
  const descriptions = {
    juno: image.alt,
    quill: "Sample conversation in Orbit. Quill reads the design notes, finds the team’s poster choice and sets a weekly recap for Fridays at 9 AM.",
    sprocket: "Sample conversation in Orbit. Sprocket reads the tide parser and asks to run cargo test tides to check how the code handles midnight.",
    tally: "Sample conversation in Orbit. Tally compares two statements and explains a $38 increase. Going back to a smaller cloud plan would save $9.",
  };
  let request = 0;

  function announce(message, error = false) {
    status.classList.toggle("visually-hidden", !error);
    status.textContent = message;
  }

  function checkImage() {
    const missing = image.complete && !image.naturalWidth;
    enlarge.hidden = !image.naturalWidth;
    image.hidden = missing;
    if (!fallback.hidden && image.naturalWidth) announce("");
    fallback.hidden = !missing;
    if (missing) {
      fallback.textContent = image.alt;
      announce("Couldn’t load the screenshot. Choose an example to retry.", true);
    }
  }

  // Build a fresh picture so the browser can pick the layout and density once.
  // Cloning a loaded image can also copy its previous decoded frame in Firefox.
  function conversation(id) {
    const picture = document.createElement("picture");
    for (const layout of layouts) {
      const source = layout.cloneNode();
      source.srcset = source.srcset.replaceAll("juno-", `${id}-`);
      picture.append(source);
    }
    const next = new Image(image.getAttribute("width"), image.getAttribute("height"));
    next.alt = descriptions[id];
    picture.append(next);
    next.srcset = `/screens/${id}-wide.webp, /screens/${id}-wide@2x.webp 2x`;
    return next;
  }

  async function show(button) {
    const id = button.dataset.example;
    const ticket = ++request;
    announce("");
    screen.removeAttribute("aria-busy");
    if (button.getAttribute("aria-pressed") === "true" && !image.hidden) return;

    screen.setAttribute("aria-busy", "true");
    const next = conversation(id);
    try {
      await next.decode();
    } catch {
      if (ticket !== request) return;
      screen.removeAttribute("aria-busy");
      announce("Couldn’t load this conversation. Choose it again to retry.", true);
      return;
    }
    if (ticket !== request) return;

    image.parentElement.replaceWith(next.parentElement);
    image = next;
    checkImage();
    screen.removeAttribute("aria-busy");
    for (const item of buttons) item.setAttribute("aria-pressed", String(item === button));
    announce(image.alt);
    if (matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      image.animate([{ opacity: .48 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      // Orbit's happy avatar hop, relative to the face's size.
      for (const bot of [button.querySelector(".bot"), document.querySelector(`.sky .${id}`)]) {
        bot.animate([
          { transform: "scale(1.08, .88) translateY(5%)" },
          { transform: "scale(.95, 1.07) translateY(-10%) rotate(6deg)", offset: .35 },
          { transform: "scale(1.04, .96) translateY(2%)", offset: .7 },
          { transform: "none" },
        ], { duration: 480, composite: "add", easing: "ease-out" });
      }
    }
  }

  screen.addEventListener("error", checkImage, true);
  screen.addEventListener("load", checkImage, true);
  checkImage();

  for (const button of buttons) button.addEventListener("click", () => show(button));
  choices.inert = false;

  const openViewer = enableViewer();
  enlarge.addEventListener("click", () => {
    openViewer(image, choices.querySelector('[aria-pressed="true"]'));
  });
}

function enableViewer() {
  const viewer = document.querySelector(".viewer");
  const title = viewer.querySelector("#viewer-title");
  const photo = viewer.querySelector(".viewer-photo");
  const zoom = viewer.querySelector("[data-zoom]");
  const full = new Image();
  photo.append(full);

  function setZoom(large) {
    photo.classList.toggle("magnified", large);
    zoom.setAttribute("aria-label", large ? "Zoom out" : "Zoom in");
    zoom.querySelector("use").setAttribute("href", large ? "/icons.svg#minus" : "/icons.svg#plus");
  }

  zoom.addEventListener("click", () => {
    // Keep the same part of the conversation centered after zooming.
    const x = (photo.scrollLeft + photo.clientWidth / 2) / full.clientWidth;
    const y = (photo.scrollTop + photo.clientHeight / 2) / full.clientHeight;
    setZoom(!photo.classList.contains("magnified"));
    photo.scrollTo(x * full.clientWidth - photo.clientWidth / 2, y * full.clientHeight - photo.clientHeight / 2);
  });
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });

  return async function openViewer(image, choice) {
    const current = image.currentSrc;
    title.replaceChildren(choice.querySelector("svg").cloneNode(true), choice.textContent);
    full.alt = image.alt;
    // Size the viewport to the original so the controls stay put while zooming.
    photo.style.aspectRatio = `${image.naturalWidth} / ${image.naturalHeight}`;
    full.src = current;
    setZoom(false);
    viewer.showModal();
    photo.scrollTo(0, 0);
    if (current.endsWith("@2x.webp")) return;

    // Keep the cached image in place if the larger one is slow or unavailable.
    const larger = new Image();
    larger.src = current.replace(".webp", "@2x.webp");
    try {
      await larger.decode();
      if (viewer.open && full.src === current) full.src = larger.src;
    } catch {
      // The original is already visible.
    }
  };
}

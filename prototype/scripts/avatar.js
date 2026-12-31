(function () {
  const TAU = Math.PI * 2;
  const SAMPLES = 96;
  const BOX = 100;
  const FILL = 97;

  const waves = (...terms) => (a) =>
    terms.reduce((sum, [amp, freq, phase = 0]) => sum + amp * Math.cos(freq * a + phase), 1);
  const superellipse = (n) => (a) =>
    (Math.abs(Math.cos(a)) ** n + Math.abs(Math.sin(a)) ** n) ** (-1 / n);
  const polygon = (sides, sharpness, turn = 0) => (a) => {
    let sum = 0;
    for (let i = 0; i < sides; i++) {
      sum += Math.max(0, Math.cos(a - turn - (i * TAU) / sides)) ** sharpness;
    }
    return sum ** (-1 / sharpness);
  };
  const times = (f, g) => (a) => f(a) * g(a);

  const shapes = {
    pebble: { label: "Pebble", radius: times(superellipse(2.5), waves([0.045, 1, 2.5], [0.02, 3, 1])), eyes: [51, 47] },
    clover: { label: "Clover", radius: waves([0.14, 4, Math.PI]), eyes: [50, 47] },
    trefoil: { label: "Trefoil", radius: waves([0.13, 3]), eyes: [50, 45] },
    petal: { label: "Petal", radius: waves([0.1, 6]), eyes: [50, 47] },
    ripple: { label: "Ripple", radius: waves([0.042, 11]), eyes: [50, 47] },
    tile: { label: "Tile", radius: superellipse(4.6), eyes: [50, 46] },
    gem: { label: "Gem", radius: polygon(6, 15, TAU / 12), eyes: [50, 47] },
    drop: { label: "Drop", radius: waves([0.16, 1], [0.1, 2], [0.07, 3], [0.03, 4]), eyes: [50, 60] },
    bean: { label: "Bean", radius: waves([0.17, 2, 1.9], [0.07, 3, 0.6]), eyes: [51, 48] },
    crest: { label: "Crest", radius: polygon(5, 9, Math.PI), eyes: [50, 47] },
    nova: { label: "Nova", radius: waves([0.15, 5], [0.03, 10]), eyes: [50, 49] },
    drift: { label: "Drift", radius: waves([0.09, 2, 0.7], [0.08, 3, 2.3], [0.04, 5, 1]), eyes: [49, 47] },
    kite: { label: "Kite", radius: polygon(4, 6, TAU / 8), eyes: [50, 49] },
  };

  const cache = new Map();

  function outline(id) {
    if (cache.has(id)) return cache.get(id);
    const { radius } = shapes[id];
    const raw = Array.from({ length: SAMPLES }, (_, i) => {
      const a = (i * TAU) / SAMPLES;
      const r = radius(a);
      return [r * Math.sin(a), -r * Math.cos(a)];
    });
    const xs = raw.map((p) => p[0]);
    const ys = raw.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const scale = FILL / Math.max(x1 - x0, y1 - y0);
    const pts = raw.map(([x, y]) => [
      BOX / 2 + (x - (x0 + x1) / 2) * scale,
      BOX / 2 + (y - (y0 + y1) / 2) * scale,
    ]);
    const at = (i) => pts[(i + SAMPLES) % SAMPLES];
    const f = (n) => n.toFixed(2);
    let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
    for (let i = 0; i < SAMPLES; i++) {
      const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      const c1 = [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6];
      const c2 = [c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6];
      d += `C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(c[0])} ${f(c[1])}`;
    }
    d += "Z";
    cache.set(id, d);
    return d;
  }

  function seedOf(text) {
    let h = 2166136261;
    for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return (h >>> 0) / 4294967296;
  }

  const eye = (x) =>
    `<g class="eye"><ellipse cx="${x}" cy="0" rx="6.3" ry="10"/><circle class="eye-glint" cx="${x + 2}" cy="-4.5" r="2.2"/></g>`;

  const face = `
    <g class="face-gaze">
      <g class="face-eyes">${eye(-12)}${eye(12)}</g>
      <path class="face-lids" d="M-19 -1q7 8 14 0M5 -1q7 8 14 0"/>
      <path class="face-smile" d="M-19 4q7 -11 14 0M5 4q7 -11 14 0"/>
    </g>`;

  Skydocked.avatar = function (bot, { size, state = "idle", track = false, ring = false, label = "" } = {}) {
    const seed = seedOf(bot.id);
    const elapsed = Skydocked.frozen ? 0 : performance.now();
    const phase = -Math.round(elapsed + seed * 9000);
    const [ex, ey] = shapes[bot.shape].eyes;
    const d = outline(bot.shape);
    const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
    return `<span class="avatar" data-state="${state}" data-shape="${bot.shape}"${track ? " data-track" : ""}${bot.color === "white" ? " data-plain" : ""} ${a11y}
      style="--size:${size};--tone:var(--bot-${bot.color});--phase:${phase}ms;--pace:${(5.2 + seed * 3.4).toFixed(2)}s">
      <svg viewBox="0 0 100 100">
        <g class="avatar-body">
          ${ring ? `<path class="avatar-ring" d="${d}"/><path class="avatar-ring is-gap" d="${d}"/>` : ""}<g class="avatar-shell"><path class="avatar-shape" d="${d}"/><path class="avatar-sheen" d="${d}"/></g>
          <g transform="translate(${ex} ${ey})">${face}</g>
        </g>
        <g class="avatar-dots"><circle cx="17" cy="50" r="11"/><circle cx="50" cy="50" r="11"/><circle cx="83" cy="50" r="11"/></g>
      </svg><span class="avatar-z" aria-hidden="true"><i>z</i><i>z</i></span></span>`;
  };

  Skydocked.avatarSheen = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
    <radialGradient id="skydocked-sheen" cx="36%" cy="22%" r="85%">
      <stop offset="0" stop-color="#fff" stop-opacity=".2"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/>
      <stop offset="1" stop-color="#000" stop-opacity=".12"/>
    </radialGradient></defs></svg>`;

  Skydocked.shapes = shapes;
  Skydocked.colors = ["white", "brown", "red", "orange", "amber", "green", "teal", "blue", "purple", "pink", "grey"];

  const REACH = 7;
  Skydocked.trackPointer = function (root) {
    root.addEventListener("pointermove", (event) => {
      for (const el of root.querySelectorAll(".avatar[data-track]")) {
        const box = el.getBoundingClientRect();
        const dx = event.clientX - (box.left + box.width / 2);
        const dy = event.clientY - (box.top + box.height / 2);
        const reach = REACH * Math.min(1, Math.hypot(dx, dy) / 220);
        const angle = Math.atan2(dy, dx);
        el.style.setProperty("--look-x", `${(Math.cos(angle) * reach).toFixed(1)}px`);
        el.style.setProperty("--look-y", `${(Math.sin(angle) * reach).toFixed(1)}px`);
      }
    });
  };
})();

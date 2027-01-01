(function () {
  const { icon, escape, markdown, avatar } = Skydocked;
  const LETTERS = "ABCDEFGHIJ";
  const APPS = { mail: "red", terminal: "grey", calendar: "blue", page: "amber" };

  const appLine = (name, glyph, extra = "") =>
    `<header class="card-app"><span class="app-icon" style="--tone:var(--bot-${APPS[glyph] || "blue"}-fill)">${icon(glyph, 13)}</span><span>${escape(name)}</span>${extra}</header>`;
  const spinner = '<i class="spinner" aria-hidden="true"></i>';

  function question(item) {
    const open = item.state === "open";
    const answered = item.state === "answered";
    const chosen = (i) => (item.answer || []).includes(i);
    const role = item.multi ? "checkbox" : "radio";
    const option = (label, i) => {
      const body = `<span class="chip">${LETTERS[i]}</span><span class="option-label">${escape(label)}</span>`;
      return open
        ? `<button class="option" role="${role}" aria-checked="${chosen(i)}" data-action="toggle-option" data-index="${i}">${body}</button>`
        : `<div class="option"${answered ? ' data-chosen="true"' : ""}>${body}</div>`;
    };
    const rows = item.options.map((label, i) => (answered && !chosen(i) ? "" : option(label, i))).join("");
    const last = item.options.length;
    const other = open && item.other
      ? `<label class="option option-other" data-chosen="${Boolean(item.otherText)}"><span class="chip">${LETTERS[last]}</span>
          <input class="option-input" data-input="other" placeholder="Something else" aria-label="Something else" value="${escape(item.otherText || "")}"></label>`
      : answered && item.otherText
        ? `<div class="option" data-chosen="true"><span class="chip">${LETTERS[last]}</span><span class="option-label">${escape(item.otherText)}</span></div>`
        : "";
    const done = open && (item.multi || item.other)
      ? '<footer class="card-actions"><button class="pill is-solid" data-action="submit-question">Done</button></footer>' : "";
    return `<section class="card question" data-state="${item.state}" aria-label="Question">
      <h3 class="card-title">${escape(item.title)}</h3>
      ${item.subtitle && !answered ? `<p class="card-subtitle">${escape(item.subtitle)}</p>` : ""}
      <div class="options" role="${open && !item.multi ? "radiogroup" : "group"}">${rows}${other}</div>${done}</section>`;
  }

  function tool(item) {
    const running = item.state === "running";
    const open = running || item.expanded;
    const step = (s) => `<li data-state="${s.done ? "done" : s.active ? "active" : "waiting"}">
      <span class="step-mark">${s.done ? icon("check", 12) : s.active ? spinner : ""}</span><span>${escape(s.label)}</span>
      ${s.detail ? `<small>${escape(s.detail)}</small>` : ""}</li>`;
    const done = item.steps.filter((s) => s.done).length;
    const percent = (count) => `${(Math.max(0, count) / item.steps.length) * 100}%`;
    return `<section class="card tool" data-state="${item.state}">
      <button class="tool-head" data-action="toggle-tool" aria-expanded="${Boolean(open)}">
        <span class="app-icon" style="--tone:var(--bot-${APPS[item.app] || "blue"}-fill)">${icon(item.app, 13)}</span>
        <span class="tool-title${running ? " shimmer" : ""}">${escape(item.title)}</span>
        <small>${running ? `${done} of ${item.steps.length}` : escape(item.took || "")}</small>
        ${icon("chevronDown", 14)}
      </button>
      ${running ? `<div class="meter" role="progressbar" aria-valuenow="${done}" aria-valuemin="0" aria-valuemax="${item.steps.length}"><i style="--from:${percent(done - 1)};width:${percent(done)}"></i></div>` : ""}
      <div class="fold"${open ? " data-open" : ""}><ol class="steps">${item.steps.map(step).join("")}</ol></div></section>`;
  }

  function approval(item) {
    if (item.state === "allowed" || item.state === "denied") {
      const allowed = item.state === "allowed";
      return `<section class="card receipt">${appLine(item.app, item.icon,
        `<span class="receipt-note">${allowed ? "Allowed" : "Denied"} · ${escape(item.rule)}</span>
         <span class="receipt-mark" data-ok="${allowed}">${icon(allowed ? "check" : "close", 12)}</span>`)}</section>`;
    }
    const busy = item.state === "processing";
    return `<section class="card approval" aria-label="Approval request">${appLine(item.app, item.icon)}
      <h3 class="card-title">${escape(item.title)}</h3>
      <p class="card-subtitle">${escape(item.body)}</p>
      <button class="link-button" data-action="toggle-details-text" aria-expanded="${Boolean(item.expanded)}">Details ${icon("chevronDown", 13)}</button>
      <div class="fold"${item.expanded ? " data-open" : ""}><p class="approval-detail">${escape(item.detail)}</p></div>
      <div class="rule">${icon("shield", 15)}<span>${item.always ? "Adding to your Allow rules" : "Asks every time"}</span><strong>${escape(item.rule)}</strong></div>
      <footer class="card-actions">
        <button class="pill is-quiet" data-action="approval-deny"${busy ? " disabled" : ""}>Deny</button>
        <span class="split"><button class="pill is-solid" data-action="approval-allow"${busy ? " disabled" : ""}>${busy ? `${spinner}Working` : item.always ? "Always allow" : "Allow"}</button>
        <button class="pill is-solid" data-action="approval-menu" aria-label="More allow options" aria-haspopup="menu"${busy ? " disabled" : ""}>${icon("chevronDown", 14)}</button></span>
      </footer></section>`;
  }

  function draft(item) {
    if (item.state !== "open" && item.state !== "editing") {
      const sent = item.state === "sent";
      return `<section class="card receipt">${appLine(item.app, item.icon,
        `<span class="receipt-note">${sent ? "Sent" : "Discarded"} · ${escape(item.title.replace(/^To /, ""))}</span>
         <span class="receipt-mark" data-ok="${sent}">${icon(sent ? "check" : "close", 12)}</span>`)}</section>`;
    }
    const editing = item.state === "editing";
    return `<section class="card draft" aria-label="Draft">${appLine(item.app, item.icon)}
      <h3 class="card-title">${escape(item.title)}</h3>
      <p class="draft-lead"><span>${escape(item.lead)}</span>${escape(item.leadValue)}</p>
      <div class="draft-bar"><span>${editing ? "Editing" : "Preview"}</span>
        <button class="link-button" data-action="draft-edit">${icon(editing ? "check" : "edit", 13)}${editing ? "Done" : "Edit"}</button></div>
      ${editing ? `<textarea class="draft-text" data-input="draft" aria-label="Message text" rows="7">${escape(item.body)}</textarea>`
        : `<div class="draft-text">${escape(item.body)}</div>`}
      <footer class="card-actions"><button class="pill is-bare" data-action="draft-discard">Discard</button>
        <button class="pill is-solid" data-action="draft-send">${escape(item.action)}</button></footer></section>`;
  }

  const files = (item) => item.items.map((f, i) =>
    `<button class="file-card" data-action="open-file" data-index="${i}">${Skydocked.fileThumb(f)}<span><b>${escape(f.name)}</b><small>${escape([f.type, f.size].filter(Boolean).join(" · "))}</small></span></button>`).join("");
  const images = (item) => `<div class="image-row" data-count="${item.items.length}">${item.items.map((f, i) =>
    f.pending ? '<span class="image-tile is-pending"></span>'
      : `<button class="image-tile" data-action="open-image" data-index="${i}" aria-label="Open ${escape(f.name)}">${Skydocked.picture(f.scene)}</button>`).join("")}</div>`;

  function bubble(item) {
    const quote = item.replyTo ? `<span class="quote">${escape(item.replyTo)}</span>` : "";
    const author = item.author ? Skydocked.bot(item.author) : null;
    const byline = author ? `<span class="byline">${avatar(author, { size: "18px" })}${escape(author.name)}</span>` : "";
    return `${byline}${quote}<div class="bubble">${markdown(item.md)}</div>`;
  }

  const RENDER = { question, tool, approval, draft, files, images, text: bubble };
  const CENTERED = {
    time: (item) => `<div class="msg-time">${escape(item.label)}</div>`,
    note: (item) => `<div class="msg-note">${escape(item.label)}</div>`,
    event: (item) => `<div class="msg-event">${escape(item.lead)} ${icon(item.icon, 13)} <span>${escape(item.detail)}</span></div>`,
  };
  const actions = `<div class="msg-actions">
    <button data-action="react-menu" aria-label="Add reaction">${icon("smile", 15)}</button>
    <button data-action="reply" aria-label="Reply">${icon("reply", 15)}</button>
    <button data-action="message-menu" aria-label="More" aria-haspopup="menu">${icon("more", 15)}</button></div>`;

  const sideOf = (item) => (CENTERED[item.kind] ? "center" : item.from === "user" ? "user" : "bot");

  function gapBefore(item, prev) {
    if (!prev) return "none";
    if (item.kind === "time") return "time";
    const [side, above] = [sideOf(item), sideOf(prev)];
    if (above === "center" || side === "center") return "center";
    if (side !== above) return "turn";
    const flat = (x) => x.kind === "text" || x.kind === "images" || x.kind === "files";
    return flat(item) && flat(prev) && !item.author ? "tight" : "stack";
  }

  const volatile = (item) => (key, value) =>
    key === "expanded" || key === "otherText" || (key === "answer" && item.state === "open") || (key === "body" && item.state === "editing") ? undefined : value;

  Skydocked.messageEntry = function (item, prev) {
    const gap = gapBefore(item, prev);
    const side = sideOf(item);
    return {
      key: item.id,
      sig: JSON.stringify(item, volatile(item)),
      attrs: { "data-gap": gap },
      html: () =>
        side === "center"
          ? CENTERED[item.kind](item)
          : `<article class="msg from-${side}" data-kind="${item.kind}" data-id="${item.id}"><div class="msg-body">${RENDER[item.kind](item)}
              ${item.reaction ? `<button class="reaction" data-action="remove-reaction" aria-label="Reaction ${item.reaction}">${item.reaction}</button>` : ""}</div>${actions}</article>`,
    };
  };

  Skydocked.plainText = (item) =>
    item.kind === "text" ? item.md.replace(/```\w*\n?/g, "").replace(/[*_`#>|]/g, "").trim() : item.title || (item.items || []).map((f) => f.name).join(", ");
})();

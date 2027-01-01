(function () {
  const cog = Array.from({ length: 73 }, (_, i) => {
    const angle = (i * Math.PI) / 36;
    const radius = 8.4 + 1.1 * Math.cos(6 * angle);
    return `${(12 + radius * Math.sin(angle)).toFixed(2)} ${(12 - radius * Math.cos(angle)).toFixed(2)}`;
  }).join("L");
  const paths = {
    skydocked: '<path transform="scale(.24)" fill="currentColor" stroke="none" d="M75 13.75A44 44 0 1 0 94 50V25L78 37.5Q69 34 59 37.5L43.75 26V50Q43.75 62.5 55 68.75C26 75 20 49 31 32Q44 14 75 13.75Z"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
    plus: '<path d="M12 4.8v14.4M4.8 12h14.4"/>',
    close: '<path d="m5 5 14 14M19 5 5 19"/>',
    gear: `<path d="M${cog}z"/><circle cx="12" cy="12" r="3"/>`,
    apps: '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.8"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.8"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.8"/><path d="M17.25 13.6v7.3M13.6 17.25h7.3"/>',
    clock: '<circle cx="12" cy="12" r="8.7"/><path d="M12 7v5.2H8"/>',
    calendar: '<path d="M4 6h16v14.5H4zM8 3v5M16 3v5"/>',
    chevronRight: '<path d="m9 5 7 7-7 7"/>',
    chevronDown: '<path d="m5 9 7 7 7-7"/>',
    chevronUp: '<path d="m5 15 7-7 7 7"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
    voice: '<path d="M3.4 9.5v5M7.7 3v18M12 7v10M16.3 3v18M20.6 9.5v5" stroke-width="2.7"/>',
    arrowUp: '<path d="M12 20V4.5M5 11.5l7-7 7 7" stroke-width="2.2"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/>',
    smile: '<circle cx="12" cy="12" r="8.7"/><path d="M8.2 13.8c1.9 3 5.7 3 7.6 0M9.2 9v.6M14.8 9v.6"/>',
    smilePlus: '<path d="M20.5 11.2A8.7 8.7 0 1 1 13.4 3.4M8.2 13.8c1.9 3 5.7 3 7.6 0M9.2 9v.6M14.8 9v.6M19 2.5v6M16 5.5h6"/>',
    reply: '<path d="M8.5 5 3.5 10l5 5M4 10h10.5a5.5 5.5 0 0 1 0 11H9"/>',
    more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.8"/>',
    copy: '<rect x="8" y="3.5" width="12.5" height="12.5" rx="1.5"/><path d="M16 20.5H3.5V8"/>',
    hash: '<path d="M9.5 4 7 20M17 4l-2.5 16M4 9h16.5M3.5 15H20"/>',
    speaker: '<path d="M4 9.5h3.5L12.5 5v14l-5-4.5H4zM16 9.5a3.7 3.7 0 0 1 0 5M18.6 7a7.4 7.4 0 0 1 0 10"/>',
    paperclip: '<path d="M8 8v8a4 4 0 0 0 8 0V6.5a2.7 2.7 0 0 0-5.4 0V15a1.3 1.3 0 0 0 2.6 0V8"/>',
    pointer: '<path d="M3.5 4.5 20.5 9l-7.5 3.5L10 20z" fill="currentColor"/>',
    record: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.2" fill="currentColor"/>',
    pin: '<path d="M14.5 3.5 20.5 9.5l-3.5 1-3.5 3.5-.5 4.5-7.5-7.5 4.5-.5L13.5 7zM8.5 15.5l-5 5"/>',
    folderPlus: '<path d="M11 19H3.5V5H9l2.5 3h9v4M17.5 14.5v6M14.5 17.5h6"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 9-5.2M18 11v5.5l1.5 1.5h-15L6 16.5M10 21h4"/><circle cx="18.5" cy="5.5" r="2.3" fill="currentColor"/>',
    window: '<path d="M7 7V4h13.5v11H17"/><rect x="3.5" y="8" width="13" height="11.5"/>',
    eyeOff: '<path d="M4 4l16 16M9.5 5.6A10 10 0 0 1 21.5 12a13 13 0 0 1-2.6 3.5M6.3 7.5A13 13 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.5 9.5 0 0 0 3.8-.8"/>',
    trash: '<path d="M4 6.5h16M9 6V3.5h6V6M6 6.5 7 20.5h10l1-14M10 10.5v6M14 10.5v6"/>',
    filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
    check: '<path d="m4.5 12.5 5 5 10-11"/>',
    shield: '<path d="M12 3 19.5 6v5.5c0 4.5-3 7.7-7.5 9.5-4.5-1.8-7.5-5-7.5-9.5V6zM8.8 12l2.3 2.3 4.3-4.5"/>',
    person: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.5-4.5 3.5-6.5 7.5-6.5s7 2 7.5 6.5"/>',
    people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5c.3-4 2.7-6 6.5-6s6.2 2 6.5 6M15.5 4.8a3.5 3.5 0 0 1 0 6.4M18 14c2 .8 3.2 2.6 3.5 5.5"/>',
    bot: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4M9 12.5v2.5M15 12.5v2.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    columns: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9 4.5v15M15.5 4.5v15"/>',
    page: '<path d="M6 3h8l4.5 4.5V21H6zM14 3v5h4.5M9 13h6M9 17h4"/>',
    download: '<path d="M12 3.5v12M6.5 10.5l5.5 5.5 5.5-5.5M4.5 20.5h15"/>',
    expand: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>',
    terminal: '<path d="m4.5 6.5 5.5 5.5-5.5 5.5M12.5 18h7"/>',
    globe: '<circle cx="12" cy="12" r="8.7"/><path d="M3.5 12h17M12 3.3c5 5 5 12.4 0 17.4-5-5-5-12.4 0-17.4z"/>',
    mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6.5L20 7"/>',
    edit: '<path d="M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19z"/>',
    star: '<path d="M12 3.5l2.6 5.5 6 .8-4.4 4.2 1.1 6L12 17.1 6.7 20l1.1-6L3.4 9.8l6-.8z" fill="currentColor"/>',
    update: '<path d="M12 4v12M6.5 10.5 12 16l5.5-5.5M5 20h14" stroke-width="2"/>',
    bars: '<path d="M5.5 20v-6M12 20V4.5M18.5 20V9.5"/>',
    vault: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><rect x="8" y="8" width="8" height="8" rx="2"/><path d="M8.3 8.3 6.6 6.6M15.7 8.3l1.7-1.7M8.3 15.7l-1.7 1.7M15.7 15.7l1.7 1.7"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12.5" rx="2"/><path d="M6.5 10h.01M10.2 10h.01M13.8 10h.01M17.5 10h.01M8 14.5h8"/>',
  };

  Skydocked.icon = function (name, size) {
    if (!paths[name]) throw new Error("Unknown icon: " + name);
    const dim = size ? ` style="width:${size}px;height:${size}px"` : "";
    return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"${dim}>${paths[name]}</svg>`;
  };
})();

/**
 * Runs in an isolated Chromium world on the one meeting the owner chose.
 * Keep Google's changing labels and caption markup out of the daemon state machine.
 * A meeting of a Workspace account can have its chat in a frame of Google Chat. There, `panel` is true and only the chat works.
 */
export const MEET_PAGE = String.raw`function (code, name, signedIn, replies, maxText, panel) {
  const here = () => panel ? location.origin === 'https://chat.google.com' : location.origin === 'https://meet.google.com' && location.pathname === '/' + code;
  const visible = (node) => !!node && node.getClientRects().length > 0 && !node.closest('[aria-hidden=true]');
  const active = (node) => visible(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true';
  const first = (selector) => Array.from(document.querySelectorAll(selector)).find(visible);
  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim();
  const controls = () => Array.from(document.querySelectorAll('button, [role=button], div[aria-label^="Turn off "]')).filter(visible);
  const label = (node) => clean(node.getAttribute('aria-label') || node.getAttribute('data-tooltip') || node.innerText);
  const button = (pattern) => controls().find((node) => pattern.test(label(node)));
  const leaveButton = () => button(/^(leave (the )?(call|meeting)|hang up)\b/i);
  const inCall = () => here() && (panel || !!leaveButton());
  // The waiting room of a signed-in account has the controls of a call, and even a chat, which only the hosts read.
  const isHeld = () => /wait (?:until|for) (?:a|the) (?:meeting )?host (?:to )?(?:brings?|lets?|admits?) you/i.test(document.body.innerText);
  // Meet shows how many people are in the call as a number on a button of its own.
  const people = () => Number(controls().map(label).find((text) => /^\d{1,4}$/.test(text)) ?? 0) || null;
  const editable = (node) => node && (node.isContentEditable || node.matches('input,textarea'));
  // The field of Google Chat says whether history is on, or leaves its name to the element around it.
  const namesChat = (node) => /^(?:(?:send|write|type|enter) (?:a )?message|message (?:everyone|the group)|history is (?:on|off))\b/i
    .test(clean(node?.getAttribute('aria-label') || node?.getAttribute('placeholder')));
  const input = () => Array.from(document.querySelectorAll('textarea,[contenteditable]:not([contenteditable=false])')).find((node) =>
    visible(node) && (namesChat(node) || (!node.getAttribute('aria-label') && namesChat(node.parentElement?.closest('[aria-label]')))));
  const available = (node) => active(node) && !node.readOnly;
  const fieldText = (node) => node.isContentEditable ? node.textContent : node.value;
  const type = (node, text) => {
    if (panel) window.focus();
    node.focus();
    if (!here() || document.activeElement !== node) return false;
    if (node.isContentEditable) getSelection().selectAllChildren(node);
    else node.select();
    document.execCommand('insertText', false, text);
    return fieldText(node) === text && document.activeElement === node;
  };

  // Meet can be slow to act on a press, and a quick second one could undo it. It
  // can also draw a control before the control works, so try again after a while.
  const pressed = new WeakMap();
  const press = (node, again = true) => {
    const last = pressed.get(node);
    if (last && (!again || Date.now() - last < 3000)) return;
    pressed.set(node, Date.now());
    node.click();
  };

  let asked = false;
  let admitted = false;
  let captionAttempt = 0;
  let chatAttempt = 0;
  let nextId = 0;
  const ids = new WeakMap();
  const lastCaption = new WeakMap();
  const seen = new Set();
  const pending = new Map();
  let pendingSize = 0;
  let overflow = false;
  let region;
  const observer = new MutationObserver(readCaptions);

  function idOf(node) {
    if (!ids.has(node)) ids.set(node, ++nextId);
    return ids.get(node);
  }

  // Meet can drop the start and correct the end in the same update. For
  // a revised ending, require two whole words to anchor the visible window.
  function matchedStart(before, text) {
    if (text === before || (text.startsWith(before) && text[before.length] === ' ')) return before.length;
    let words = 0;
    let matched = 0;
    for (let i = 0; i < before.length; i++) {
      if (before[i] === ' ' && (text[i] === ' ' || i === text.length) && ++words >= 2) matched = i;
      if (before[i] !== text[i]) break;
    }
    return matched;
  }

  // Align the window with the longest shared start at a sentence boundary.
  // Ties favor an ordinary revision. Null means there is no clear overlap.
  function scrolledOff(last, text) {
    if (!last) return null;
    const { prefix, text: before } = last;
    if (prefix && text.startsWith(prefix + before)) return '';
    if (text.startsWith(before) || before.startsWith(text)) return prefix;
    let best = matchedStart(before, text);
    let kept = best ? prefix : null;
    if (prefix && text.startsWith(prefix)) {
      const restored = matchedStart(before, text.slice(prefix.length));
      if (restored > best) { best = restored; kept = ''; }
    }
    for (const match of before.matchAll(/[.!?] /g)) {
      const at = match.index + 2;
      const length = matchedStart(before.slice(at), text);
      if (length > best) { best = length; kept = prefix + before.slice(0, at); }
    }
    return kept;
  }

  function queue({ id, speaker, text, prefix }) {
    const line = prefix + text;
    pendingSize += line.length - (pending.get(id)?.text.length || 0);
    if (pendingSize > maxText || (pending.size >= 100 && !pending.has(id))) {
      overflow = true;
      return;
    }
    pending.set(id, { id, speaker: speaker.slice(0, 100), text: line });
  }

  function readCaptions() {
    if (!here() || !admitted || !region) return;
    const rows = new Map();
    for (const body of region.querySelectorAll('.ygicle,.iTTPOb,.bh44bd,[data-caption-text]')) {
      if (body.parentElement.closest('.ygicle,.iTTPOb,.bh44bd,[data-caption-text]')) continue;
      const row = body.closest('.nMcdL,.TBMuR,[data-caption-id]') || body.parentElement;
      rows.set(row, (rows.get(row) || '') + ' ' + body.textContent);
    }
    for (const [row, words] of rows) {
      const text = clean(words);
      if (!text) continue;
      const previous = lastCaption.get(row);
      const label = clean(row.querySelector('.NWpY1d,.zs7s8d,.KcIKyf,.adE6rb > div > span,[data-speaker]')?.textContent);
      if (previous && previous.text === text && (!label || label === previous.speaker)) continue;
      const overlap = scrolledOff(previous, text);
      const speaker = label || (overlap !== null ? previous.speaker : '');
      const changed = previous?.speaker && speaker !== previous.speaker;

      // The new speaker's words can arrive one update before their name.
      // Keep one discarded version, without a chain of earlier corrections.
      // Restore it if the new label confirms that the row changed hands.
      if (changed && previous.displaced && text.startsWith(previous.text)) queue(previous.displaced);
      const last = changed ? undefined : previous;
      const id = last?.id ?? ++nextId;
      const prefix = last ? overlap ?? last.prefix : '';
      const displaced = last && overlap === null
        ? { id, speaker: last.speaker, text: last.text, prefix: last.prefix } : last?.displaced;
      const turn = { id, speaker, text, prefix, displaced };
      queue(turn);
      if (overflow) return;
      lastCaption.set(row, turn);
    }
  }

  function watchCaptions() {
    const next = document.querySelector('[role=region][aria-label="Captions" i]') ||
      document.querySelector('[role=region][tabindex="0"] .nMcdL')?.closest('[role=region]');
    if (next === region) return;
    observer.disconnect();
    region = next;
    if (region) {
      observer.observe(region, { childList: true, characterData: true, subtree: true });
      readCaptions();
    }
  }

  // "@Sam when?" or "Sam, when?". Replies start with "Sam (AI):" and have no @, so the Bot never answers itself.
  const isAddressed = (text) => {
    const at = text.startsWith('@') ? 1 : 0;
    return text.slice(at, at + name.length).toLowerCase() === name.toLowerCase() &&
      (at ? /^[\s,:!?]|^$/ : /^[,:]/).test(text.slice(at + name.length));
  };

  /**
   * Only return new messages addressed to this Bot. Never replay a room's earlier conversation.
   * They can come from the Bot's own account, because its owner can be in the call with it.
   */
  function mentions(seed) {
    const messages = [];
    const rows = document.querySelectorAll('[data-message-id],.Ge9Kpc[aria-live="polite"] > *,[role="list"][aria-live="polite"] [jsname="dTKtvb"]');
    for (const row of rows) {
      if (!visible(row)) continue;
      if (row.matches('[jsname="dTKtvb"]') && row.parentElement.closest('[data-message-id]')) continue;
      const id = row.getAttribute('data-message-id') || idOf(row);
      if (seen.has(id)) continue;
      // In Google Chat, the button that pins a message has the id of the message too.
      if (row.matches('button,[role=button]') || row.querySelector('[data-message-id]:not(button,[role=button])')) continue;
      if (!row.hasAttribute('data-message-id') && row.querySelector('[jsname="dTKtvb"]')) continue;
      const grouped = row.parentElement.matches('.Ge9Kpc') && row.firstElementChild?.firstElementChild?.lastElementChild?.lastElementChild;
      const body = row.querySelector('[data-message-text],[jsname="dTKtvb"]') || grouped;
      // Without a known body, the name of the sender and the time are lines of their own.
      const lines = ((body || row).innerText || row.textContent).split('\n').map(clean).filter(Boolean);
      const text = body ? lines.join(' ') : lines.find(isAddressed) || lines[0];
      if (!text) continue;
      seen.add(id);
      if (seen.size > 5000) { overflow = true; break; }
      // A message with an id is new even if the panel was closed when it came.
      const isHistory = seed === 'all' || (seed === 'unnamed' && !row.hasAttribute('data-message-id'));
      if (!isHistory && messages.length < 4 && isAddressed(text)) messages.push(text.slice(0, 600));
    }
    return messages;
  }

  function takeCaptions() {
    const captions = Array.from(pending.values());
    pending.clear();
    pendingSize = 0;
    return { captions, overflow };
  }

  const joinButton = () => button(/^(ask to join|join now|join the call now|join here too)$/i) ||
    Array.from(document.querySelectorAll('[role=menuitem]')).find((node) => visible(node) && /^join here too$/i.test(label(node)));
  const nameField = () => first('input[aria-label="Your name" i],input[aria-label="Enter your name" i],input[placeholder="Your name" i]');

  function lobby() {
    const text = document.body?.innerText || '';
    if (/denied your request|request to join (?:was|has been) denied|no one responded|not allowed to join|you (?:were|have been) removed/i.test(text))
      return { state: 'denied' };
    if (/couldn['’]t find (?:this|the) meeting|invalid meeting|meeting (?:code|link) (?:is|has) (?:expired|invalid)|check your meeting code|meeting (?:has )?ended/i.test(text))
      return { state: 'invalid' };
    const needsLogin = /sign in to join|sign in (?:with|using) a Google Account to join|only (?:users|people) .* can join/i.test(text);
    if (/your browser is not supported/i.test(text))
      return { state: 'unsupported' };
    if (/you (?:can['’]t|cannot) join/i.test(text))
      return { state: needsLogin ? 'login' : 'blocked' };
    // Since October 2026 Meet asks a signed-out visitor to choose this before it
    // shows the name field. A saved profile that lands here has lost its login.
    const guest = button(/^continue as (?:a )?guest$/i);
    if (active(guest)) {
      if (signedIn) return { state: 'login' };
      press(guest);
      return { state: 'opening' };
    }
    if (needsLogin) return { state: 'login' };
    const noMedia = button(/^(?:continue|join) without (?:a )?(?:microphone|camera|audio|video)(?: (?:and|or) (?:microphone|camera|audio|video))?$/i);
    // This can be the request to join, so never repeat it.
    if (active(noMedia)) { press(noMedia, false); return { state: asked ? 'waiting' : 'opening' }; }
    if (/asking to join|waiting for (?:the host|someone)|you['’]ll join .*lets you in/i.test(text))
      return { state: 'waiting' };
    const join = joinButton();
    if (asked) return { state: active(join) ? 'opening' : 'waiting' };
    const dismiss = button(/^(?:dismiss|got it)$/i);
    if (active(dismiss)) { press(dismiss); return { state: 'opening' }; }
    const field = nameField();
    if (signedIn && field) return { state: 'login' };
    if (!signedIn) {
      if (!active(field)) return { state: 'opening' };
      const display = name + ' (notes)';
      if (field.value !== display) { type(field, display); return { state: 'opening' }; }
    }
    // The Bot's account is already in this call. "Switch here" would take the
    // call away from its other device, so look for the choice to join beside it.
    const more = !join && button(/^switch here$/i) && button(/^other (?:ways to join|joining options)$/i);
    if (!active(join) && !active(more)) return { state: 'opening' };
    // The browser has denied capture. Also turn off any enabled Meet controls before requesting entry.
    const media = controls().find((node) => active(node) && /^turn off (?:your )?(?:microphone|camera)\b/i.test(label(node)));
    if (media) { press(media); return { state: 'opening' }; }
    if (more) { press(more); return { state: 'opening' }; }
    asked = true;
    join.click();
    return { state: 'waiting' };
  }

  function afterCall() {
    // A participant can put any message in chat. Only trust Meet's own heading.
    for (const heading of document.querySelectorAll('h1,h2,[role="heading"]')) {
      if (!visible(heading) || region?.contains(heading) || heading.closest('[data-message-id],.Ge9Kpc,[role="list"][aria-live]')) continue;
      const text = clean(heading.innerText);
      if (/^you(?: were| have been|['’]ve been) removed from (?:the |this )?(?:call|meeting)\b/i.test(text))
        return { state: 'removed' };
      if (/^(?:you(?: have|['’]ve)? left the (?:call|meeting)|(?:the |this )?(?:meeting|call) (?:has )?ended|the host ended the (?:meeting|call))\b/i.test(text))
        return { state: 'ended' };
    }
    return { state: 'gone' };
  }

  let chatField;
  let historyUntil;
  /** The messages of a room load after its field in Google Chat, so those of the first moments are history. */
  function readChat() {
    const field = input();
    if (!available(field)) return { chat: false, messages: [] };
    historyUntil ??= Date.now() + (panel ? 2500 : 0);
    const seed = Date.now() <= historyUntil && (panel || chatField === undefined) ? 'all' : chatField !== field ? 'unnamed' : null;
    chatField = field;
    return { chat: true, messages: mentions(seed) };
  }
  /** Says what the page has, without the text or the name of anyone. */
  const outline = () => ({
    host: location.host, fields: document.querySelectorAll('textarea,[contenteditable]').length, isNamed: !!input(),
    messages: document.querySelectorAll('[data-message-id]').length, frames: document.querySelectorAll('iframe').length,
    hasChatButton: !!chatButton(), width: innerWidth, controls: controls().length, people: people() ?? 0,
    hasNameField: !!nameField(), hasJoinButton: !!joinButton(),
  });
  const chatButton = () => button(/^(chat with (?:everyone|others)|open chat|in-call messages|chat)\b/i) ||
    first('button[data-panel-id="2"],[role="button"][data-panel-id="2"]');
  let lastField;
  let unsent;
  function userEdited(event) {
    if (event.target === lastField) unsent = undefined;
  }
  return {
    readChat,
    outline,
    /** With the chat in a frame, elsewhere is true and this page has none to open. */
    step(elsewhere) {
      if (!here()) return { state: 'redirect' };
      if (!inCall()) return admitted ? afterCall() : lobby();
      if (!admitted && isHeld()) return lobby();
      admitted = true;
      watchCaptions();
      const cc = button(/^(turn (?:on|off) captions|captions and translation)\b/i);
      const enabled = cc ? /^turn off/i.test(label(cc)) || cc.getAttribute('aria-pressed') === 'true' ||
        (!!region && /^captions and translation/i.test(label(cc))) : !!region;
      let shortcut = false;
      if (!enabled && active(cc) && Date.now() - captionAttempt > 5000) {
        captionAttempt = Date.now();
        if (/^turn on/i.test(label(cc))) cc.click();
        else {
          // Meet puts the cursor in the chat when it opens, and there the shortcut would be a letter.
          const field = document.activeElement;
          if (editable(field) && field === input() && !fieldText(field)) field.blur();
          shortcut = !editable(document.activeElement);
        }
      }
      let messages = [];
      let chat = false;
      if (replies) {
        ({ chat, messages } = readChat());
        if (!chat && !elsewhere && Date.now() - chatAttempt > 10_000) {
          const open = chatButton();
          if (active(open) && open.getAttribute('aria-pressed') !== 'true' && open.getAttribute('aria-expanded') !== 'true') {
            chatAttempt = Date.now();
            open.click();
          }
        }
      }
      return { state: 'live', enabled, chat, shortcut, messages, people: people(), ...takeCaptions() };
    },
    write(text) {
      if (!replies || !inCall()) return false;
      const field = input();
      if (!available(field)) return false;
      // A failed Enter can leave our own draft behind. Any edit, even one
      // that restores the same words, gives the field back to the user.
      const draft = fieldText(field);
      if (draft && (field !== lastField || draft !== unsent)) return false;
      if (!type(field, text)) return false;
      lastField = field;
      unsent = text;
      field.addEventListener('input', userEdited, { once: true });
      return inCall() && field === input() && document.activeElement === field && fieldText(field) === text;
    },
    submitted() {
      if (!inCall() || lastField !== input() || clean(fieldText(lastField))) return false;
      unsent = undefined;
      return true;
    },
    /** For a field that takes Enter as a new line. Presses nothing unless our own reply is still there. */
    send() {
      const field = input();
      if (!inCall() || !field || field !== lastField || fieldText(field).trim() !== unsent?.trim()) return false;
      const control = button(/^send (?:a )?message\b/i);
      if (!active(control)) return false;
      control.click();
      return true;
    },
    leave() {
      // Meet may remove its controls between the last read and the last word.
      observer.disconnect();
      readCaptions();
      const control = here() && (leaveButton() || (asked && !admitted && button(/^cancel( request)?$/i)));
      const clicked = active(control);
      if (clicked) control.click();
      return { clicked, ...takeCaptions() };
    },
  };
}`;

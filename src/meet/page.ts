/**
 * Runs in an isolated Chromium world on the one meeting the owner chose.
 * Keep Google's changing labels and caption markup out of the daemon state machine.
 * A meeting of a Workspace account can have its chat in a frame of Google Chat. There, `panel` is true and only the chat works.
 */
export const MEET_PAGE = String.raw`function (code, name, signedIn, replies, maxText, panel, entry = 'background', avatarVideo = false) {
  const assisted = entry === 'assisted';
  const userSubmits = entry === 'manual' || assisted;
  const filled = new WeakSet();
  const here = () => panel ? location.origin === 'https://chat.google.com' :
    location.origin === 'https://meet.google.com' && (location.pathname === '/' + code || location.pathname === '/meet/' + code);
  // Passive browser timing only. Some origins withhold status (zero). Never
  // send the resource URL, response text or any other page data to the log.
  let lookup;
  let mediaClick;
  let timing;
  function observeLookup(entries) {
    for (const item of entries) {
      if (lookup?.status === 403 || !item.name.includes('ResolveMeetingSpace') ||
          !['fetch', 'xmlhttprequest'].includes(item.initiatorType)) continue;
      const url = URL.parse(item.name);
      if (!url || !['https://meet.google.com','https://meetings.googleapis.com','https://meetings.clients6.google.com'].includes(url.origin) ||
          !/[./]MeetingSpaceService[./]ResolveMeetingSpace$/.test(url.pathname)) continue;
      lookup = item.responseStatus >= 100 && item.responseStatus < 600
        ? { status: item.responseStatus, start: item.startTime, end: item.responseEnd } : undefined;
    }
  }
  if (!panel && !signedIn && typeof PerformanceObserver !== 'undefined') {
    timing = new PerformanceObserver(list => {
      observeLookup(list.getEntries());
      if (lookup?.status === 403) denyLookup();
    });
    timing.observe({ type: 'resource', buffered: true });
  }
  async function noGuestEntry() {
    if (timing) {
      observeLookup(timing.takeRecords());
      // Meet can display the refusal on receipt of the response headers.
      // Give the browser a moment to publish the completed resource timing.
      // The refusal is final. Do not inspect or interact with the form again.
      if (!lookup) {
        await new Promise(resolve => setTimeout(resolve, 300));
        observeLookup(timing.takeRecords());
      }
      timing.disconnect();
    }
    // The dialog can hide an already completed refusal. Use the browser's
    // resource clock, not the time the observer or the next poll ran. Omit
    // ties because reduced timer precision can hide the actual order.
    let lookupAtMedia;
    if (lookup && mediaClick !== undefined && lookup.end > 0) {
      if (lookup.end < mediaClick) lookupAtMedia = 'complete';
      else if (lookup.start > mediaClick) lookupAtMedia = 'not_started';
      else if (lookup.start < mediaClick && lookup.end > mediaClick) lookupAtMedia = 'pending';
    }
    return { state: 'no_guest_entry', ...(lookup && { lookupStatus: lookup.status }), ...(lookupAtMedia && { lookupAtMedia }) };
  }
  const visible = (node) => !!node && node.getClientRects().length > 0 && !node.closest('[aria-hidden=true],[inert]') &&
    getComputedStyle(node).visibility === 'visible';
  const active = (node) => visible(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true';
  const first = (selector) => Array.from(document.querySelectorAll(selector)).find(visible);
  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim();
  const controls = () => Array.from(document.querySelectorAll('button, [role=button], div[aria-label^="Turn off "]')).filter(visible);
  const labelledBy = node => Array.from(node.ariaLabelledByElements || []).filter(visible).map(label => label.innerText).join(' ');
  const label = (node) => clean(node.getAttribute('aria-label') || labelledBy(node) || node.getAttribute('data-tooltip') || node.innerText);
  const matches = (node, pattern) => pattern.test(label(node)) || pattern.test(clean(node.innerText));
  const button = (pattern) => {
    const found = controls().filter((node) => matches(node, pattern));
    return found.find(active) || found[0];
  };
  const leaveButton = () => button(/^(leave (the )?(call|meeting)|hang up)\b/i);
  const inCall = () => here() && (panel || !!leaveButton());
  const noticeSelector = 'h1,h2,h3,[role=heading],[role=alert],[role=status],[role=dialog],[role=alertdialog],dialog';
  const wordsSelector = '.ygicle,.iTTPOb,.bh44bd,[data-caption-text]';
  const participantText = '[data-message-id],.Ge9Kpc,[role=list][aria-live],[role=region][aria-label="Captions" i],.nMcdL,[data-caption-id],' + wordsSelector;
  function* textNodes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) yield node;
  }
  // A message or caption can quote any notice. Do not let one control admission.
  function notices() {
    return Array.from(document.querySelectorAll(noticeSelector))
      .filter(node => visible(node) && !node.closest(participantText) && !node.querySelector(participantText))
      .map(node => clean(node.innerText));
  }
  // The same page may contain an inaccessible old sign-in screen, chat history
  // and captions. Only the visible pre-join UI can describe the guest's state.
  function lobbyText() {
    let text = '';
    let block;
    for (const node of textNodes(document.body)) {
      const parent = node.parentElement;
      if (parent.closest(participantText) || !visible(parent) || !node.data.trim()) continue;
      const next = parent.closest('p,div,li,button,' + noticeSelector);
      text += (block === next ? ' ' : '\n') + clean(node.data);
      block = next;
    }
    return text.trim();
  }
  function refusal(text) {
    if (/denied your request|request to join (?:was|has been) (?:denied|declined)|you were denied entry/i.test(text)) return 'denied';
    if (/you (?:were|have been) removed/i.test(text)) return 'removed';
    if (/no one responded|nobody responded/i.test(text)) return 'no_response';
    if (/couldn['’]t find (?:this|the) meeting|invalid meeting|meeting (?:code|link) (?:is|has) (?:expired|invalid)|check your meeting code|meeting (?:has )?ended/i.test(text))
      return 'invalid';
    if (/your browser is not supported/i.test(text)) return 'unsupported';
    if (/(?:anonymous (?:users|participants)|guests) (?:are not allowed to|can['’]t|cannot) join|(?:meeting|call) (?:is not open to|doesn['’]t allow) guests/i.test(text))
      return 'guests_blocked';
    if (/^\s*(?:you (?:must|need to) (?:be signed in|sign in)|sign[- ]in is required)(?: (?:with|using) (?:a |your )?Google Account)?(?: to join\b|[.!]?\s*$)/im.test(text) ||
      /^(?:only (?:users|people) (?:signed in|with a Google Account)\b.*\bcan join|you (?:can['’]t|cannot) join .*unless you(?:['’]re| are) signed in)\b/im.test(text)) return 'login';
    // Optional sign-in links and conditional help also appear on working guest forms.
    if (/you (?:can['’]t|cannot) join|not allowed to join|only (?:users|people) .* can join/i.test(text.replace(/if you (?:can['’]t|cannot) join\b/gi, '')))
      return 'blocked';
  }
  // A waiting room can have call controls and a chat that only hosts read.
  const isHeld = (text) =>
    /wait(?:ing)? (?:until|for) (?:a|the) (?:meeting )?host (?:to )?(?:brings?|lets?|admits?) you|you(?:['’]re| are) in (?:the |a )?waiting room/i.test(text) ||
    /^(?:you(?:['’]re| are) )?(?:asking to join|waiting for (?:(?:(?:the|a) )?(?:meeting )?host|someone))\b/im.test(text) ||
    /wait until.{0,30}host|lets? you in\b/i.test(text) ||
    /^(?:(?:your )?request to join (?:has been|was) sent|(?:you (?:were|have been) )?sent to (?:the |a )?waiting room)/im.test(text);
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
  let sentBack = false;
  let nameChanged = false;
  const guestName = name + ' (AI Bot) - transcribing';
  const namesGuest = text => /^(?:enter )?your name(?: to join)?$/i.test(clean(text));
  const nameField = () => {
    const fields = Array.from(document.querySelectorAll('input')).filter(node => node.type === 'text' &&
      (namesGuest(node.ariaLabel) || namesGuest(node.placeholder) || namesGuest(labelledBy(node)) ||
        Array.from(node.labels).some(label => visible(label) && namesGuest(label.innerText))));
    return fields.find(available) || fields.find(visible);
  };
  const joinLabel = /^(?:ask to join(?: this (?:meeting|call))?|join now|join the call now)(?:\s*\([^)]*\))?$/i;
  const guestLabel = /^(?:continue|join) as (?:a )?guest$/i;
  let checkedCamera = false;
  const cameraLabel = /^turn (?:on|off) (?:your )?camera(?:\s*\([^)]*\))?$/i;
  const isCamera = node => active(node) && cameraLabel.test(label(node)) && !matches(node, joinLabel);
  const mediaLabel = /^(?:continue|join) without (?:a )?(?:microphone|camera|audio|video)(?: (?:and|or) (?:microphone|camera|audio|video))?$/i;
  // A refusal ends the attempt, even if Meet leaves other controls visible.
  let refusalScreen;
  // Electron can report a denial before resource timing has the body.
  // A later lookup must never reclassify an existing request.
  function denyLookup() {
    if (!asked && !admitted && !signedIn && !panel) refusalScreen ??= noGuestEntry();
  }
  // Drain completed requests before acting even if the observer callback
  // has not run yet. A hidden cross-origin status is not a denial.
  function checkLookup() {
    if (!timing || asked || refusalScreen) return;
    observeLookup(timing.takeRecords());
    if (lookup?.status === 403) denyLookup();
  }
  function rejection(text) {
    const stopped = refusal(text);
    if (!stopped) return;
    const beforeForm = stopped === 'blocked' && !signedIn && !asked && !button(guestLabel) && !nameField() &&
      !active(button(joinLabel)) && notices().some(text => refusal(text) === 'blocked') && button(/^return to home screen$/i);
    refusalScreen = beforeForm ? noGuestEntry() : { state: stopped };
    return refusalScreen;
  }
  // The visible window has one submitter. In automatic mode a user click
  // can otherwise race the reader. In user-submitted modes allow one named gesture.
  if (entry !== 'background') {
    let implicitButton;
    // Chromium can run timers between Enter and the form's default click.
    // Keep the exception narrow to this key press and the original control.
    window.addEventListener('keyup', event => {
      if (event.isTrusted && event.key === 'Enter') implicitButton = undefined;
    }, true);
    window.addEventListener('blur', () => { implicitButton = undefined; });
    const confirm = (event) => {
      if (!here() || admitted || !event.isTrusted) return;
      if (avatarVideo && event.type === 'keydown' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'e') checkedCamera = true;
      if (event.type === 'keydown' && event.key !== 'Enter') return;
      const field = nameField();
      const control = event.target.closest('button,[role=button]');
      if (avatarVideo && event.type === 'click' && isCamera(control)) checkedCamera = true;
      if (userSubmits && !asked && event.type === 'click' && active(control) && matches(control, mediaLabel)) mediaClick ??= performance.now();
      if (event.type === 'keydown' ? event.target !== field
          : !active(control) || !matches(control, joinLabel)) return;
      checkLookup();
      // Pressing Enter while Meet still has the submit button disabled is
      // not a request. Keep the form available for the actual gesture.
      if (!refusalScreen && userSubmits && available(field) && field.value === guestName &&
          (event.type !== 'keydown' || active(button(joinLabel)))) {
        if (!asked || (event.type === 'click' && control === implicitButton && !event.detail)) {
          asked = true;
          implicitButton = event.type === 'keydown' ? button(joinLabel) : undefined;
          return;
        }
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (refusalScreen || !userSubmits || asked || !available(field) || field.value === guestName) return;
      field.setCustomValidity('Enter the guest name shown in Skydocked: ' + guestName);
      field.addEventListener('input', () => field.setCustomValidity(''), { once: true });
      field.reportValidity();
    };
    window.addEventListener('click', confirm, true);
    window.addEventListener('keydown', confirm, true);
    window.addEventListener('input', (event) => {
      // A change after submission invalidates the identity. Clearing "asked"
      // here would allow a second automatic request on an unchanged form.
      if (!admitted && asked && event.target === nameField() && event.target.value !== guestName) nameChanged = true;
    }, true);
  }
  let captionAttempt = 0;
  let chatAttempt = 0;
  let nextId = 0;
  const ids = new WeakMap();
  let lastCaption = new WeakMap();
  const seen = new Set();
  const pending = new Map();
  let pendingSize = 0;
  // Send only a turn number across the fast path. Caption text and names
  // stay on the normal, ordered notes path. Repeat the number on read so a
  // missed notification (including the first live screen) is recoverable.
  let onTurn, lastSpeaker, turnNumber = 0, lastWords = -Infinity;
  function notifyTurn(speaker) {
    const now = performance.now();
    const current = speaker || lastSpeaker || '';
    if (current !== lastSpeaker || now - lastWords > 2000) {
      turnNumber++;
      try { onTurn(turnNumber); } catch { /* the next read carries the turn */ }
    }
    lastSpeaker = current;
    lastWords = now;
  }
  let overflow = false;
  let region;
  const heldWords = new WeakSet();
  // Meet can append rows between polls and reuse them on admission. Remember
  // text node identities only. Changing the markup cannot release old words.
  function holdWords() {
    for (const body of document.querySelectorAll(wordsSelector)) {
      for (const node of textNodes(body)) heldWords.add(node);
    }
  }
  const holding = new MutationObserver(() => {
    if (document.querySelector(wordsSelector) && isHeld(lobbyText())) holdWords();
  });
  const observer = new MutationObserver(readCaptions);

  function waiting() {
    if (!signedIn && !asked) return { state: 'wrong_guest' };
    if (admitted) {
      // A host can send someone back to the waiting room. Forget the chat
      // cursor and row identities so neither history nor corrections cross it.
      admitted = false;
      sentBack = true;
      observer.disconnect();
      region = undefined;
      lastCaption = new WeakMap();
      lastSpeaker = undefined;
      chatField = historyUntil = lastField = unsent = undefined;
    }
    holdWords();
    holding.observe(document.body, { childList: true, subtree: true });
    return { state: 'waiting' };
  }

  function interruption() {
    if (!admitted) return;
    const texts = notices();
    return afterCall(texts) || (texts.some(isHeld) && waiting());
  }
  const canChat = () => inCall() && (panel || (admitted && !interruption()));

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

  function readCaptions(changes = []) {
    if (!here() || !admitted || interruption() || !visible(region)) return;
    // A renderer can clear and reuse the very same text node. Only an
    // observed blank after admission separates new speech from held words.
    for (const change of changes) {
      if (change.type === 'characterData' && !change.oldValue.trim()) heldWords.delete(change.target);
    }
    const rows = new Map();
    for (const body of region.querySelectorAll(wordsSelector)) {
      if (!visible(body) || body.parentElement.closest(wordsSelector)) continue;
      const row = body.closest('.nMcdL,.TBMuR,[data-caption-id]') || body.parentElement;
      const nodes = Array.from(textNodes(body));
      const words = body.querySelector('[aria-hidden=true],[inert]') || nodes.some(node => heldWords.has(node))
        ? nodes.filter(node => !heldWords.has(node) && visible(node.parentElement)).map(node => node.data).join('')
        : body.innerText;
      rows.set(row, (rows.get(row) || '') + ' ' + words);
    }
    let latest;
    for (const [row, words] of rows) {
      const text = clean(words);
      if (!text) continue;
      const previous = lastCaption.get(row);
      const label = clean(Array.from(row.querySelectorAll('.NWpY1d,.zs7s8d,.KcIKyf,.adE6rb > div > span,[data-speaker]')).find(visible)?.innerText);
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
      latest = turn;
    }
    if (onTurn && latest) notifyTurn(latest.speaker);
  }

  const captionRegion = () => first('[role=region][aria-label="Captions" i]') ||
    first('[role=region][tabindex="0"] .nMcdL')?.closest('[role=region]');
  function watchCaptions() {
    const next = captionRegion();
    if (next === region) return;
    observer.disconnect();
    region = next;
    if (region) {
      observer.observe(region, { childList: true, characterDataOldValue: true, subtree: true, attributeFilter: ['hidden', 'aria-hidden', 'inert', 'class', 'style'] });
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

  let signInSince;
  const opening = (prompt) => entry === 'automatic' ? { state: 'opening', prompt } : { state: 'opening' };
  function continueWithoutMedia(control) {
    if (entry === 'automatic' && !asked) mediaClick ??= performance.now();
    press(control, false);
    return asked ? { state: 'requesting' } : opening('media');
  }
  const withoutMedia = () => (avatarVideo && button(/^continue without (?:a )?(?:microphone|audio)$/i)) || button(mediaLabel);
  // Only the isolated avatar browser opts in. Once the preview is on, or
  // once we try to enable it, never reverse a manual or host change.
  function prepareAvatar() {
    if (!avatarVideo || checkedCamera || asked || admitted) return false;
    const camera = controls().find(isCamera);
    if (!camera) return false;
    checkedCamera = true;
    if (/^turn off/i.test(label(camera))) return false;
    press(camera, false);
    return true;
  }
  function lobby(noMedia = withoutMedia()) {
    if (!document.body) return { state: 'opening' };
    // Meet hides the lobby from accessibility while this dialog is open, but
    // body.innerText still includes the screen underneath it.
    if (userSubmits && !asked && noMedia && noMedia.closest('[role=dialog],dialog')) {
      // With an avatar, leave any choice that could disable video to the user.
      if (assisted && (!avatarVideo || !matches(noMedia, /camera|video/i)) && active(noMedia) && matches(noMedia, /^continue /i) && !matches(noMedia, joinLabel)) {
        mediaClick ??= performance.now();
        press(noMedia, false);
      }
      return { state: 'guest_window', prompt: 'media' };
    }
    if (!userSubmits && active(noMedia) && matches(noMedia, /^continue /i) && noMedia.closest('[role=dialog],dialog')) {
      return continueWithoutMedia(noMedia);
    }
    const text = lobbyText();
    const mentionsLogin = /sign in (?:with (?:a |your )?Google (?:Account )?|using a Google Account )?to join|(?:must|need to) (?:be signed in|sign in)|unless you(?:['’]re| are) signed in|only (?:users|people) (?:signed in|with a Google Account) .*can join/i.test(text);
    // A link saying "Sign in to join" can appear before the guest form.
    // Only an explicit requirement or a dedicated sign-in screen ends the attempt.
    const signInOnly = /^sign in to join$/i.test(clean(text)) && !first('a,button,[role=button],input');
    if (signInOnly) signInSince ??= Date.now();
    else signInSince = undefined;
    if (signInOnly && Date.now() - signInSince >= 3000) return { state: 'login' };
    const stopped = rejection(text);
    if (stopped) return stopped;
    const guest = button(guestLabel);
    const field = nameField();
    const join = controls().find(node => active(node) && matches(node, joinLabel)) ||
      (signedIn && Array.from(document.querySelectorAll('button,[role=button],[role=menuitem]')).find(node => active(node) && matches(node, /^join here too$/i)));
    // Instructions on the form can describe waiting before anyone has asked.
    if ((!field && !guest && !join && isHeld(text)) || (asked && notices().some(isHeld))) return waiting();
    if (!signedIn && !asked && field && field.maxLength >= 0 && field.maxLength < guestName.length) return { state: 'wrong_guest' };
    const prompt = field ? 'name' : guest ? 'guest' : mentionsLogin ? 'sign_in' : 'loading';
    if (available(field) && prepareAvatar()) return userSubmits ? { state: 'guest_window', prompt: 'media' } : opening('media');
    if (userSubmits) {
      if (asked) return { state: 'requesting' };
      // Prepare only the guest form. Never activate a Join control here.
      // Don't replace a person's edits or retry a field that rejected the fill.
      if (assisted && !field && active(guest) && matches(guest, /^continue as (?:a )?guest$/i) && !matches(guest, joinLabel)) {
        press(guest, false);
        return { state: 'guest_window', prompt: 'guest' };
      }
      if (assisted && available(field)) {
        if (!field.value && !filled.has(field)) {
          filled.add(field);
          type(field, guestName);
        }
        if (field.value === guestName) return { state: 'guest_window', prompt: 'ready' };
      }
      return { state: 'guest_window', prompt };
    }
    // A sign-in invitation can appear next to a working guest path.
    if (!asked && active(guest)) {
      if (signedIn) return { state: 'login' };
      press(guest);
      return opening('guest');
    }
    if (signedIn && field) return { state: 'login' };
    // A click alone does not establish that Meet is waiting for a host.
    if (active(noMedia) && (asked || matches(noMedia, /^continue /i))) {
      return continueWithoutMedia(noMedia);
    }
    if (asked) return { state: 'requesting' };
    const dismiss = button(/^(?:dismiss|got it)$/i);
    if (active(dismiss)) { press(dismiss); return opening(prompt); }
    if (!signedIn) {
      if (!available(field)) return opening(prompt);
      if (field.value !== guestName) { type(field, guestName); return opening('name'); }
    }
    // The Bot's account is already in this call. "Switch here" would take the
    // call away from its other device, so look for the choice to join beside it.
    const more = signedIn && !join && button(/^switch here$/i) && button(/^other (?:ways to join|joining options)$/i);
    if (!active(join) && !active(more)) return opening(prompt);
    // Always mute the microphone. Leave the isolated avatar camera alone.
    const media = controls().find(node => active(node) && !/^turn on\b/i.test(label(node)) &&
      matches(node, avatarVideo ? /^turn off (?:your )?microphone\b/i : /^turn off (?:your )?(?:microphone|camera)\b/i));
    if (media) { press(media); return opening('media'); }
    if (more) { press(more); return opening(prompt); }
    asked = true;
    join.click();
    return { state: 'requesting' };
  }

  function afterCall(texts) {
    // A participant can put any message in chat. Only trust Meet's own heading.
    for (const text of texts) {
      if (/^you(?: were| have been|['’]ve been) removed from (?:the |this )?(?:call|meeting)\b/i.test(text))
        return { state: 'removed' };
      if (/^(?:you(?: have|['’]ve)? left the (?:call|meeting)|(?:the |this )?(?:meeting|call) (?:has )?ended|the host ended the (?:meeting|call))\b/i.test(text))
        return { state: 'ended' };
    }
  }

  let chatField;
  let historyUntil;
  /** The messages of a room load after its field in Google Chat, so those of the first moments are history. */
  function readChat() {
    const field = input();
    if (!available(field)) return { chat: false, messages: [] };
    historyUntil ??= Date.now() + (panel ? 2500 : 0);
    const seed = !chatField || (panel && Date.now() <= historyUntil) ? 'all' : chatField !== field ? 'unnamed' : null;
    chatField = field;
    return { chat: true, messages: mentions(seed) };
  }
  /** Says what the page has, without the text or the name of anyone. */
  const outline = () => ({
    host: location.host, fields: document.querySelectorAll('textarea,[contenteditable]').length, isNamed: !!input(),
    messages: document.querySelectorAll('[data-message-id]').length, frames: document.querySelectorAll('iframe').length,
    hasChatButton: !!chatButton(), width: innerWidth, controls: controls().length, people: people() ?? 0,
  });
  const chatButton = () => button(/^(chat with (?:everyone|others)|open chat|in-call messages|chat)\b/i) ||
    first('button[data-panel-id="2"],[role="button"][data-panel-id="2"]');
  function captions() {
    const toggle = button(/^turn (?:on|off) captions\b/i) ||
      Array.from(document.querySelectorAll('[role=menuitem],[role=menuitemcheckbox],[role=switch]'))
        .find(node => active(node) && matches(node, /^turn (?:on|off) (?:captions\b|to see captions as people speak)/i));
    const cc = toggle || button(/^captions and translation\b/i);
    const enabled = cc ? matches(cc, /^turn off\b/i) || cc.getAttribute('aria-pressed') === 'true' ||
      cc.getAttribute('aria-checked') === 'true' || (!toggle && !!region) : !!region;
    let shortcut = false;
    if (!enabled && active(cc) && Date.now() - captionAttempt > 5000) {
      if (toggle) {
        captionAttempt = Date.now();
        cc.click();
      } else if (entry !== 'background') {
        // The extension has no keyboard channel. Open the visible CC menu
        // once and wait for its explicit toggle. Never select translation.
        const expanded = cc.getAttribute('aria-expanded');
        const popup = cc.matches('[aria-haspopup=menu],[aria-haspopup=true]');
        if (expanded === 'false' || (expanded === null && (popup || cc.getAttribute('aria-pressed') === 'false'))) press(cc, false);
      } else {
        // The keyboard shortcut would type into a chat draft.
        captionAttempt = Date.now();
        const field = document.activeElement;
        if (editable(field) && field === input() && !fieldText(field)) field.blur();
        shortcut = !editable(document.activeElement);
      }
    }
    return { enabled, shortcut };
  }
  let lastField;
  let unsent;
  function userEdited(event) {
    if (event.target === lastField) unsent = undefined;
  }
  return {
    readChat,
    canChat,
    onTurn(send) { onTurn = send; },
    hasMotion() { return !!onTurn; },
    denyLookup,
    canListen() {
      return admitted && canChat() && !isHeld(lobbyText()) && !captionRegion() &&
        !button(/^turn off captions\b/i);
    },
    outline,
    /** With the chat in a frame, elsewhere is true and this page has none to open. */
    step(elsewhere) {
      if (!here()) return { state: 'redirect' };
      checkLookup();
      if (refusalScreen) return refusalScreen;
      if (nameChanged) return { state: 'wrong_guest' };
      const interrupted = interruption();
      // The caption observer or a chat send may have noticed the move
      // between reads. Flush only words queued before it paused capture.
      if (sentBack) {
        sentBack = false;
        return { state: 'waiting', ...((pending.size || overflow) && { beforeWaiting: takeCaptions() }) };
      }
      if (interrupted) return interrupted;
      if (!inCall()) return admitted ? { state: 'gone' } : lobby();
      if (!admitted) {
        // Meet can render a leave button and a host-only chat while admission
        // is still pending. A stale leave button also survives some denials.
        const noMedia = withoutMedia();
        if (noMedia || (!signedIn && (nameField() || active(button(joinLabel)) || active(button(guestLabel))))) return lobby(noMedia);
        const text = lobbyText();
        const stopped = rejection(text);
        if (stopped) return stopped;
        if (!signedIn && !asked) return { state: 'wrong_guest' };
        if (isHeld(text)) return waiting();
        if (!active(leaveButton()) || !controls().some(node => active(node) &&
          matches(node, /^(?:turn (?:on|off) captions|captions and translation|share screen|present now)\b/i))) {
          return { state: asked ? 'requesting' : 'opening' };
        }
      }
      if (!admitted) {
        timing?.disconnect();
        holding.disconnect();
      }
      admitted = true;
      watchCaptions();
      const { enabled, shortcut } = captions();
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
      return { state: 'live', enabled, chat, shortcut, messages, people: people(),
        ...(onTurn && pending.size && { avatarTurn: turnNumber }), ...takeCaptions() };
    },
    write(text) {
      if (!replies || !canChat()) return false;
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
      return canChat() && field === input() && document.activeElement === field && fieldText(field) === text;
    },
    submitted() {
      if (!canChat() || !lastField || lastField !== input() || clean(fieldText(lastField))) return false;
      unsent = undefined;
      return true;
    },
    /** For a field that takes Enter as a new line. Presses nothing unless our own reply is still there. */
    send() {
      const field = input();
      if (!canChat() || !field || field !== lastField || fieldText(field).trim() !== unsent?.trim()) return false;
      const control = button(/^send (?:a )?message\b/i);
      if (!active(control)) return false;
      control.click();
      return true;
    },
    leave() {
      timing?.disconnect();
      // Meet can remove its controls or replace the caption region between
      // the last read and the last word.
      observer.disconnect();
      if (admitted && here()) region = captionRegion();
      readCaptions();
      holding.disconnect();
      const control = here() && !refusalScreen && !afterCall(notices()) && (admitted || (asked && !userSubmits)) &&
        (leaveButton() || (!admitted && button(/^cancel( request)?$/i)));
      const clicked = active(control);
      if (clicked) control.click();
      return { clicked, ...takeCaptions() };
    },
  };
}`;

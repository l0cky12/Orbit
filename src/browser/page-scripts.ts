/* These run in a world of their own, where they do not see what the page changed in JavaScript. */

/** A control inside the approved one is a different control, unless it says the same, such as a button that fills a link. */
export const IS_ON_TOP = `function (x, y, label) {
  const hit = this.getRootNode().elementFromPoint(x, y);
  if (hit === null) return false;
  if (hit.closest('label')?.control === this) return true;
  if (!this.contains(hit)) return false;
  const nearest = hit.closest('a[href], button, input, select, textarea, summary, [role], [contenteditable], [tabindex], [onclick]');
  const isControl = nearest !== null && !['img', 'none', 'presentation', 'text'].includes(nearest.getAttribute('role'));
  return !isControl || nearest.contains(this) || (nearest.getAttribute('aria-label') ?? nearest.textContent).replace(/\\s+/g, ' ').trim() === label;
}`;

export const HAS_FOCUS = 'function () { return this.getRootNode().activeElement === this; }';

export const IS_LOADED = 'document.readyState === "complete"';

export const HAS_PAINTED = 'performance.getEntriesByType("paint").length > 0';

export type Login = { site: string; isPassword: boolean };

/** One step, so that the page cannot move the focus between the check and the text. */
export const PUT_TEXT = `function (text, login) {
  const refusal = () => {
    if (!login) return '';
    if (location.host !== login.site || !isSecureContext || !this.isConnected) return 'the page is not a secure page of ' + login.site;
    if (this instanceof HTMLInputElement && (this.type === 'password') === login.isPassword) return '';
    return login.isPassword ? 'this is not a password field' : 'this is not a field for a user name';
  };
  if (refusal()) return refusal();
  if (this instanceof HTMLSelectElement) {
    const option = [...this.options].find(({ label }) => label.trim() === text.trim());
    if (!option) return 'the list has no option ' + JSON.stringify(text);
    this.value = option.value;
    this.dispatchEvent(new Event('input', { bubbles: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
    return '';
  }
  this.focus();
  if (this.getRootNode().activeElement !== this) return 'the page moved the focus to something else, so nothing was typed. Call browser_read to see the page now.';
  if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) this.select();
  else getSelection().selectAllChildren(this);
  // The page runs its own code when a field gets the focus.
  if (refusal()) return refusal();
  const isDone = document.execCommand(text === '' ? 'delete' : 'insertText', false, text);
  return isDone || text === '' ? '' : 'this control does not take text';
}`;

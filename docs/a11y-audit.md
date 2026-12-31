# Skydocked accessibility audit

This audit covers the Skydocked browser preview (`app/`) as served by Vite. It looks at keyboard navigation, focus visibility, Escape handling, and color contrast on the main views. Automated checks live in `e2e/a11y.spec.ts`. The Playwright smoke suite is in `e2e/smoke.spec.ts`.

The audit ran on 24 December 2026 against the sample conversation, with Chromium at 1280×800. Dark theme is the default. Light theme was checked by switching `data-theme`.

The original audit recorded a missing focus indicator on the chat message field. The outline was added, and later removed on purpose. Finding 1 records that exception.

## How to re-run

```sh
npm --prefix app ci
npm run test:e2e:install
npm run test:e2e
```

`e2e/a11y.spec.ts` asserts the keyboard paths that currently work, checks WCAG AA contrast on primary chrome, and attaches axe-core results for the main views. Known contrast failures are recorded here so the suite can stay green while those tokens are still in use.

## Scope

| View | How it was opened |
|---|---|
| Main chat | `/` |
| Onboarding wizard | `/?onboarding` |
| Model picker | Composer model pill |
| Settings, General | `Ctrl+,` |
| Settings, Providers | Settings → Providers |

The browser preview uses the mock conversation and sample providers. Native desktop chrome, tray menus, and Quick Chat were out of scope.

## Keyboard navigation

### What works

- The first Tab stops on the main window are Search, Create Bot, the Bot list, the account menu, Connect apps, Update ready, the current Bot identity, Share, then message actions, then the composer.
- Focused buttons and Bot rows show a 2px solid accent outline (`:focus-visible` in `app/src/styles/base.css`).
- `Ctrl+,` opens Settings and moves focus to the current page button in the settings nav.
- Tab stays inside an open Settings dialog.
- Escape closes Settings, the model picker, and the onboarding wizard. Closing the picker returns focus to the model pill.
- The onboarding wizard moves focus to the name field on its first page, and to its heading (`tabIndex={-1}`) on the page with the AI accounts. Its status is a live region, so a finished sign-in or a stopped background service is spoken.
- Start chatting closes the wizard and focuses the composer.
- The model picker keeps arrow keys inside a pane and wraps Tab inside the picker.

### Findings

1. **Accepted exception. The message field shows no focus ring.**
   Browsers match `:focus-visible` on a text field after a click too, so the 2px accent outline was on screen whenever someone typed. The product owner asked to remove it. Instead, the border of the field turns a stronger grey, and the text cursor blinks. This is quieter than the ring that every other control keeps. The picture shows the field at rest and with focus, in both themes. The main chrome test in `e2e/a11y.spec.ts` checks the border and the missing ring.
   ![The message field at rest and with a stronger grey border while it has focus, in the dark and the light theme](images/message-field.png)

2. **Several other fields also hide the native outline.**  
   Find, palette search, library search, picker search, and some option inputs set `outline: none`. Some of those wrappers change border color on `:focus-within`, which is a weaker but visible cue. Picker search uses that pattern.  
   **Recommendation:** give every text field either a `:focus-visible` outline or a `:focus-within` ring with at least 3:1 contrast against the surrounding surface.

3. **No skip link.**  
   Reaching the composer from a fresh load takes many Tab presses because every message exposes reaction, reply, and more buttons.  
   **Recommendation:** add a “Skip to message” link as the first focusable control, targeting `#composer-input`.

4. **Menu items use background color instead of an outline.**  
   `.menu-item:focus` sets `outline: none` and a hover background. That is visible, but the contrast between `--menu` and `--menu-hover` is modest.  
   **Recommendation:** keep the background change and add a 2px inset outline or a left accent bar on `:focus`.

5. **Message action buttons sit in the tab order for every message.**  
   This is reachable, but it makes the conversation expensive to leave with the keyboard.  
   **Recommendation:** keep the buttons available, and consider showing them in the tab order only when the message is focused or hovered, with arrow-key movement inside a message toolbar.

6. **Onboarding heading focus has no ring.**  
   `.onboarding h2 { outline: none; }` is acceptable for a programmatic heading if the dialog itself is named, which it is (`Set up Skydocked`). No change required unless the heading becomes a tab stop.

7. **Resolved. Tab skips the inactive composer button.**
   From Dictate, Tab moves to Start voice chat when the message is empty or to Send when there is text or an attachment. Only the active button appears in the accessibility tree. Activating Send with the keyboard returns focus to the message field.

## Escape handling

| Surface | Escape result |
|---|---|
| Settings dialog | Closes |
| Model picker | Closes and restores focus to the model pill |
| Onboarding wizard | Closes |
| Composer attach menu | Existing visual tests already cover this |

Native `<dialog>` cancel handling is in place. No Escape regression was found on the audited views.

## Color contrast

WCAG AA asks for 4.5:1 for normal text and 3:1 for large text and UI components. Ratios below were measured from computed colors and from the theme tokens.

### Passing pairs

| Pair | Theme | Ratio |
|---|---|---|
| Body text `#f5f5f5` on `#121212` | Dark | 17.18:1 |
| Sidebar preview `#acacac` on `#0e0e0e` | Dark | 8.50:1 |
| Faint note `#8c8c8c` on `#121212` | Dark | 5.57:1 |
| Body text `#1c1c1c` on `#fcfcfc` | Light | 16.61:1 |
| Sidebar preview `#646464` on `#f5f5f5` | Light | 5.43:1 |
| Faint text `#6f6f6f` on `#fcfcfc` | Light | 4.90:1 |
| Accent focus ring `#458dfa` on `#121212` | Dark | 5.75:1 |
| User bubble white on blue fill `#0f60cc` | Both | 5.89:1 |

Primary chrome on the main window meets AA. The smoke contrast test locks body, identity, Share, and Bot bubble text at 4.5:1 or better.

### Failing or borderline pairs

| Issue | Measured | Where | Recommendation |
|---|---|---|---|
| User bubble text on green Bot fill | 3.91:1 (`#ffffff` on `#0d944c`) | Marlow and other green Bots, 15px | Darken `--bot-green-fill` (and any other fill under 4.5:1) or use a darker text color. Blue fill already passes. |
| Skipped question subtitle and options | 3.42:1 (`#6f6f6f` on `#1b1b1b`) | Dark, skipped question card | Raise `--card-dim-soft` in the dark theme to at least `#8c8c8c`. |
| Skipped question title | 3.36:1 (`#8c8c8c` on `#ffffff`) | Light, skipped question card | Darken light `--card-dim` to about `#6f6f6f`. |
| Skipped question subtitle and options | 2.55:1 (`#a2a2a2` on `#ffffff`) | Light, skipped question card | Darken light `--card-dim-soft` to at least `#6f6f6f`. This is the worst contrast in the audit. |
| Settings helper text | 3.39:1 (`#6f6f6f` on `#1c1c1c`) | Dark Settings notes such as “Takes effect in the desktop build” | Use `--text-soft` (`#acacac`) for `.setting-row small`, or lighten `--text-faint`. axe reported 2 nodes on General; more rows use the same token. |
| Composer placeholder | 3.33:1 (`#707070` on `#1f1f1f`) | Dark composer | Lighten `--text-placeholder` toward `#8c8c8c` or higher. Placeholders still need 4.5:1 when they are the only label; the field also has `aria-label="Message"`. |
| Composer placeholder | 3.45:1 (`#8a8a8a` on `#ffffff`) | Light composer | Darken light `--text-placeholder` to about `#6f6f6f`. |
| Light accent on light background | 3.99:1 (`#1a7bf0` on `#fcfcfc`) | Light focus rings and links | Darken light `--accent` slightly if the ring is the only focus cue. 3:1 is enough for a UI component, but 4.5:1 is safer for text links. |

axe-core, with WCAG 2 A/AA tags, reported only `color-contrast` violations on the audited views:

- Main chat, dark: 7 nodes (green user bubbles and the skipped question card)
- Main chat, light: 9 nodes (green user bubbles and the skipped question card)
- Model picker: the same conversation nodes behind the picker
- Settings General, dark: 2 helper-text nodes in the first axe slice; the same token is used on more rows
- Onboarding: none. `e2e/onboarding.spec.ts` keeps it at none for the first page and for the trouble, ready and stopped states, in both themes and at 1280 and 420 pixels wide
- Settings Providers: none

## Other observations

- The conversation log uses `role="log"` and `aria-live="off"`. New replies are announced through `document.ariaNotify` when the browser supports it. That path was not re-tested with a screen reader in this pass.
- Icon-only buttons on the audited views have `aria-label`s (Search, Create Bot, Attach, Dictate, Send, Close).
- Settings page buttons use `aria-current="page"`.
- The model picker trigger exposes the current model and reasoning level in `aria-label`.
- Provider setup buttons use `aria-expanded` and `aria-controls`.
- The sample Providers page in the browser preview does not show API key fields, because the preview saves no keys. Setup steps still render.

## Recommended order of fixes

1. Darken light `--card-dim-soft` so skipped question text meets 4.5:1.
2. Raise dark `--card-dim-soft` and Settings helper text to 4.5:1.
3. Darken green (and any other) user-bubble fills that sit under 4.5:1 with white text.
4. Add a skip link to the composer.
5. Bring placeholder colors up to 4.5:1.

# Search conversations

Find text in the current chat or jump to a message in another Bot's history.

## Sub-features

- `find` counts and highlights matches within a chat.
- `jump` opens the selected message in its original conversation.

## How to get to it (user POV)

Press Ctrl+F inside a chat. For all conversations press Ctrl+K or click Search in the sidebar.

## Driving it with Playwright

Preconditions: Marlow has three matches for `windows`. Sprocket has an older message about high tide.

Run `app/.agents/skills/verify/run search`.

- Press Ctrl+F. Fill the focused Find in chat textbox with `windows`. Check `#find-count` for `1/3`. Enter advances and wraps. Shift+Enter wraps back. Click Previous match and Next match to check both directions.
- Enter `no such words anywhere`. Expect No matches and no current highlight. Escape hides the search. Reopen in a fresh test, search for `poster`, expect `1/1` and click Close find.
- Start at `/?demo&bot=marlow` for each global entry. Press Ctrl+K or click Search. Fill the Search combobox with `yesterday's high tide` and select the matching option. The dialog closes. Expect Sprocket in `#identity` and the marked message ending in `after midnight` in view.

## Gotchas

The target already exists in Sprocket's history. Check that the jump scrolls it into view. A match in the document alone is insufficient.

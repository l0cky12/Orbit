# Search conversations

Find text in the current chat or jump to a message in another Bot's history.

## Sub-features

- `find` counts and highlights matches within a chat.
- `jump` opens the selected message in its original conversation.

## How to get to it (user POV)

Press Ctrl+F inside a chat. For all conversations press Ctrl+K or Ctrl+Shift+F, or click Search in the sidebar. This dialog also finds skills by name or description, Bots, routines, Library files, commands and Settings pages.

## Driving it with Playwright

Preconditions: Marlow has three matches for `windows`. Sprocket has an older message about high tide.

Run `app/.agents/skills/verify/run search`.

- Press Ctrl+F. Fill the focused Find in chat textbox with `windows`. Check `#find-count` for `1/3`. Enter advances and wraps. Shift+Enter wraps back. Click Previous match and Next match to check both directions.
- Enter `no such words anywhere`. Expect No matches and no current highlight. Escape hides the search. Reopen in a fresh test, search for `poster`, expect `1/1` and click Close find.
- In a fresh chat, find `zinc bookmark`. Send `A zinc bookmark would help.` with Find open. Expect `1/1` and a highlight in the new message.
- Start at `/?demo&bot=marlow` for each global entry. Press Ctrl+K or click Search. Fill the Search combobox with `yesterday's high tide` and select the matching option. The dialog closes. Expect Sprocket in `#identity` and the marked message containing `yesterday's high tide after midnight` in view.

The spec also simulates delayed results from the desktop app. Search for `quartz`. When **Quartz skill** appears first, **Quartz tide first** should stay selected.

## Gotchas

The target already exists in Sprocket's history. Check that the jump scrolls it into view. A match in the document alone is insufficient.

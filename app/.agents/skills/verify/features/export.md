# Export a conversation

Save a Bot's conversation as readable Markdown or structured JSON.

## Sub-features

- `markdown` preserves speaker labels and message text.
- `json` preserves Bot identity and message records.
- `decision` includes a denied approval in another Bot's export.

## How to get to it (user POV)

Right-click a Bot in the sidebar and choose Export as Markdown or Export as JSON.

Settings > General > Backup and import also saves one conversation as HTML, Markdown or JSON, saves all of them as `skydocked-backup-<time>.json`, and imports JSON as read-only copies. No spec covers that dialog.

## Driving it with Playwright

Preconditions: Marlow has messages from both speakers. Sprocket awaits approval.

Run `app/.agents/skills/verify/run export`.

- Right-click `#sidebar [data-bot="marlow"]`. Register `page.waitForEvent("download")` before clicking each menu item.
- Choose Export as Markdown. Check the toast and read `skydocked-marlow.md`. Expect a Marlow heading, both speaker labels and the first visible user message. Exclude the simulation notice.
- Choose Export as JSON in a fresh test. Parse `skydocked-marlow.json`. Expect format `skydocked-conversation`, version 1, Marlow's identity, a valid date and both speakers' messages.
- Open `/?demo&bot=sprocket`, click Deny and export Sprocket as Markdown. Check `skydocked-sprocket.md` for the approval question and the denied outcome.

## Gotchas

Playwright removes downloads when the context closes. The spec reads them before teardown. The trace records the assertions. Copy the file with `download.saveAs` before closing if the review needs the original bytes.

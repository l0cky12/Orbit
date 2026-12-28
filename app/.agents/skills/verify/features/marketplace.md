# Marketplace

Run `app/.agents/skills/verify/run marketplace`. In the demo, press Ctrl+Shift+M
to open Connect apps. The search box should have focus.

- Type `app`. Press Up to wrap to the last suggestion and Down to return to the first.
  Type `Google Drive` and press Enter to preview permissions without signing in.
- Open apps through both the catalog and search. Check that each opens its own
  details. Switch Google tabs with the arrow keys and check that the search
  text survives when you close the details.
- Preview Obsidian before adding it. Check that Remove Obsidian gets focus.
  Use a fresh demo for the Gmail connection and removal test.

The suite also checks skill packs, Bot templates and scrolling at narrow widths.
The template test intercepts the external catalog request.

The Marketplace command uses `marketplace.config.ts` to pause 180 ms between
Playwright actions. After Escape, the previous dialog stays in the DOM for
160 ms. Reopening the same app during that interval can match both dialogs.

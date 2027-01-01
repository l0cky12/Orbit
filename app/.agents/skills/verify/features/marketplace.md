# Marketplace

Run `app/.agents/skills/verify/run marketplace`. In the demo, press Ctrl+Shift+M
to open Apps. The search box should have focus.

- Type `app`. Press Up to wrap to the last suggestion and Down to return to the first.
  Type `Google Drive` and press Enter to preview permissions without signing in.
- Open apps through both the catalog and search. Check for a single detail page
  inside Apps. Use Back or Escape and check that the filter, search text, focus
  and scroll position are restored.
- Preview Obsidian before adding it. Use a fresh demo for the Gmail connection
  and removal test.

The suite also checks skill packs, the Bot templates website button and scrolling
at 390 and 1280 pixels. Screenshots of browse and detail are saved in the test output.
Playwright intercepts the template website and the Canva and Vercel sign-in pages.
Expect these URLs in the trace even when the test uses simulated accounts.

To check **Decline update**, use the spec's simulated catalog update. The regular
demo has no second version. Connect **P-Stack** under **Skills** and refresh the
catalog. Open **Review update P-Stack**. Select **Review update** to preview
seven skills. Decline the update and check that all six installed skills remain
connected for all Bots.

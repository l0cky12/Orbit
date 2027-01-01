# Weekly usage

Run `app/.agents/skills/verify/run usage` after doctor. The chart test opens `/?demo` on Thursday, Dec 24, 2026 in Chicago. It saves screenshots in the test results directory.

Press Ctrl+, and select Usage. The week has 1,000 simulated tokens. Hover over Tuesday or tab to the chart from the grouping menu and press Right. Move the pointer off the chart first, or Tab lands on the hovered day. You account for 300 of Tuesday's 580 tokens. Friday through Sunday have no values.

These daily numbers need the spec's frozen clock. The demo moves later calls to today, so on a Monday all 1,000 tokens fall on Monday, and on a Tuesday 830 fall on Tuesday. The weekly total stays at 1,000.

Use the grouping menu to check each breakdown. Pick By provider and click OpenAI. Its two models account for 600 and 150 tokens. Check that Tuesday drops to 490 tokens. Switch to By source and confirm the filtered total stays at 750. Clear the provider filter to restore 1,000 tokens.

## Weekly limits

The second test starts with a fresh demo. Limits stay in memory for that page.

1. Under **Weekly limits**, select **Add** and choose **Marlow**. Enter `lots` and save. Expect a request for a number.
2. Save `3M`. Check for **0 of 3M tokens**. **At the limit** changes from **Stop** to **Use qwen3:8b**.
3. Add **Morning brief (routine)** with `500k`. Check for **0 of 500K tokens**. Select **Use llama3.2:3b** under **At the limit**.
4. Change Marlow's limit. Clear **Tokens each week** and save. Marlow's limit disappears.

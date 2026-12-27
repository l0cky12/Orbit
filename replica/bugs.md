# Reproduced issues

|ID|Severity|Steps, baseline result and correction|
|---|---|---|
|B01|S3|F02-H1. After Alt+Down from Marlow, Ctrl+[ left Quill active. The visit trail returns to Marlow.|
|B02|S3|F03-H1. Ctrl+L on the chat header left focus there. It now moves to the composer after reading any selected transcript text.|
|B03|S3|F06-H1. Turning spelling off saved a preference but the DOM property remained true. Both composer types now apply it.|
|B04|S3|F05-H1. Ctrl+Shift+W opened zero dialogs. It now opens one catalog.|
|B05|Test|The Page layout test still expected the 340px split view removed by 0a2ba084. Assert full width, hidden panes and a visible composer.|
|B06|Test|The goals test measured during the compact rail animation when two inbox buttons were accessible. Wait for the outgoing button to leave, then check the original geometry.|
|B07|S3|In native WebKitGTK open Connect apps and press Escape with the empty search focused. The catalog stayed open. Explicit Escape clears a query first, then closes on a second press.|
|B08|S3|The global input style hid room checkboxes. Restore native appearance on the list inputs and verify the checked style in the live rooms flow.|
|B09|S3|Shrinking the window to 1100px let animated panes squeeze the chat below 480px. Cap the rendered pane widths relative to their parent, including before React processes the resize. The regression test observes the whole resize with both panes maximized.|

Reproducers are in [desktop shortcuts](../e2e/desktop-shortcuts.spec.ts), [layout](../e2e/chat-layout.spec.ts), [goals](../e2e/goals.spec.ts) and [history](../app/test/visits.test.mjs). Missing capabilities and untested states are listed separately in [recon](recon.md).

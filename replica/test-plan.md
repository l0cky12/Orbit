# Reproduction on Linux

Use Node 24, a test profile and the prerequisites in the [feature map](../docs/feature-map.md). Use synthetic names and text. Never test against a personal provider. Run from the root.

```sh
npm ci && npm --prefix app ci && npm --prefix e2e ci
npm run build && npm --prefix app run build
npm --prefix e2e exec -- playwright install chromium --only-shell
npm --prefix e2e test -- desktop-shortcuts.spec.ts chat-layout.spec.ts goals.spec.ts
node --test app/test/visits.test.mjs
npm run verify:live -- rooms
npm --prefix app run test:interact -- "every listed shortcut runs without an error"
cargo build --locked --manifest-path src-tauri/Cargo.toml
run=$(mktemp -d)
mkdir -p "$run/agentd"
printf '{"port":0}\n' > "$run/agentd/config.json"
HOME="$run" AGENTD_HOME="$run/agentd" ORBIT_AGENTD="$PWD/dist/main.js" src-tauri/target/debug/orbit
```

Keep the same test directory on restart. Use a window manager for F11. The native test used Rust 1.98.1, WebKitGTK, a 1280×820 window and Xvfb. XTest supplied keystrokes and pointer events. Native login, live microphone input and a paid model are unnecessary for these cases.

|Case|Procedure and expected result|
|---|---|
|F01-H1/N1|Fresh profile shows provider setup. Confirm missing and signed-out provider statuses. Dismiss without configuring a service. External account completion is out of this test.|
|F02-H1|Create a second Bot with Ctrl+N. Click the first, then second. Ctrl+[ returns to the first and Ctrl+] reopens the second. Hold Ctrl, tap Tab and check the proposed name. Release Ctrl to switch.|
|F02-E1/N1|Escape cancels the preview. Shift reverses direction. Re-selecting a Bot does not duplicate a visit. Taking a different branch after going back clears forward history. Deleted IDs are skipped. History clears on restart.|
|F03-H1|Drag across text in the initial interview. Ctrl+L adds it to the draft. Repeat with no selection to check focus only. Edit to a test name. Shift+F6 moves focus to the sidebar. Ctrl+Enter advances the interview once.|
|F03-E1/N1|Repeat with a nonempty draft, Unicode, a modal and after reload. Ctrl+Enter in find must not submit chat. Ctrl+Alt+U and Ctrl+Shift+U should reverse the same read flag.|
|F04-H1|In a wide layout drag both borders. Tab to a separator and use arrows, Home and End. Reload to verify persistence and double-click to reset.|
|F04-E1|At 1100px check for at least 480px of chat after maximizing each pane. At 390×844 check the controls disappear and keyboard help has no horizontal overflow.|
|F05-N1/H1|With one Bot Ctrl+Shift+N explains the minimum. With two, open it, enter planning, pick the lead, search for a name with no matches, clear with Escape, filter to the second Bot, pick it, clear and create. Reopen on restart. Ctrl+Shift+W opens the catalog even without configured providers. Type cal. Escape clears the search, then closes the dialog.|
|F06-H1|Disable spelling in General, reload and inspect the textarea's spellcheck property. Ctrl+= enlarges the app, Ctrl+- reduces it and Ctrl+0 resets it. F11 twice sets then clears the fullscreen state. Verify with xprop on the Skydocked window.|

The browser tests exercise DOM behavior with Skydocked's existing preview dataset. The room recording uses agentd. No test equates a preview response with provider delivery.

## Additional room checks

Use the real local daemon with no provider configured. In a room, type sample and submit. Select the text of the resulting user bubble. Ctrl+L should place sample in the input. Append a space and two, use Shift+F6 to leave the input and Ctrl+Enter to submit. Expect one new message and a visible provider error. Restart the same profile and reopen the room. The automated rooms flow uses the repository's test provider to cover a successful reply and lead routing.

The default CSS reset used to hide membership checkboxes. Verify visible empty and checked states in both New room and Change Bots. Enter in the filter must not submit the form. Escape clears a nonempty filter. Verify both members are checked and the first is marked Lead after clearing.

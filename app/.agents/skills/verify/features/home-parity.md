# Local desktop and Home

Run doctor. On Linux, install Node 24, Rust 1.98 or newer, the WebKit development packages, Bubblewrap, and a sandbox-capable Chrome.
Check `rustc --version` in the shell that will run the test. The harness calls Cargo through `PATH`.

Before a rerun, move any evidence you need from `artifacts/parity/desktop` to a private directory. The harness reuses filenames.
Run these commands from the repository root.

```sh
npm ci && npm run build
npm --prefix app ci && npm --prefix app run build
npm --prefix e2e ci
(cd e2e && npx playwright install ffmpeg)
SKYDOCKED_CHROMIUM=/usr/bin/google-chrome-stable npm run verify:home-parity
```

The test uses disposable profiles and synthetic credentials. Keep the default loopback transport. Never point it at an existing server or data directory. The browser replaces the webview. Rust dispatches the selected production commands through Tauri's mock runtime. See the command list in [the harness](../../../../../scripts/verify/home-parity.mjs). Window callbacks, chat events, model discovery responses, voice and Cloud setup are simulated. Add any essential new command to that list before relying on the result.

Check all eleven Settings pages locally, after confirming **Upload settings**, offline, after sign-in expiry, disconnected, reconnected and after restart. Confirm that Vault retains the training entry, the second profile saves one imported chat, and Boxes still opens with the Home process stopped. Change line wrapping and spelling on different devices offline. Confirm both pending indicators, restart Home and verify both changes in each saved checkpoint. Add Work before enrollment and Personal while connected. The loopback model service rejects the wrong key. Verify discovery offline from Home and again for both accounts after restart. Check that the second profile has neither account.

Change the accent to different colors offline. Restart the second profile, review Green against Pink, select Green and check both saved values. Stop Home, list the two sync devices and revoke the second enrollment using the private server CLI. Confirm the first profile still syncs when the other is denied. The fixture advances expiry by changing the private test server’s grant file while stopped. Confirm sign-in expiry leaves local work available. Disconnect, sign in again, disconnect and restart. See screenshots and WebM files in `artifacts/parity/desktop`. Inspect each recording for secrets before sharing. The raw directory contains logs and intermediate files and must stay private.

For protocol, conflict, account and interrupted-write coverage run these additional checks.

```sh
node --test app/test/preference-sync.test.mjs app/test/sync-persistence.test.mjs app/test/home-history.test.mjs
npx vitest run test/home-sync.test.ts test/home-gateway.test.ts --maxWorkers=1 --maxConcurrency=2
cargo test --manifest-path src-tauri/Cargo.toml --locked -j1 --test home --test boxes_sync
```

Run the provider, ACP and Vault journeys separately. The [parity matrix](../../../../../docs/local-first.md) distinguishes fixtures from live services. The older `home` flow requires the operator's private Cloud checkout and exercises the explicitly selected remote workspace.

# Skydocked problem reports

The desktop app sends a problem report without asking the user to sign in. This Cloudflare Worker files it as an issue in the private repository [l0cky12/Skydocked-reports](https://github.com/l0cky12/Skydocked-reports/issues). It holds the key of a GitHub App that is installed only there, so the key cannot reach the code.

## Test locally

Run these commands in `infra/report-worker` with Node 24.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The tests run in the Workers runtime with a fake GitHub. They check the signature on the app token, the requested permissions, the issue body and token revocation. The build runs Wrangler in dry-run mode. Neither step publishes anything.

To run the desktop checks, use these commands at the repository root.

```sh
npm --prefix app ci
npm --prefix app run build
node --test app/test/bug-report.test.mjs
node tools/visual/saving.mjs 'bug report'
cargo test --locked --manifest-path src-tauri/Cargo.toml --test reports
```

The visual checks use a local desktop stand-in and headless Chromium. Set `SKYDOCKED_CHROMIUM` to the browser executable if Playwright has no Chromium installed. The Rust tests use a loopback HTTP server.

## Turn on the service

1. Register a GitHub App under the repository owner's account. Turn off webhooks and user authorization. Grant **Issues** read and write access. GitHub adds read-only metadata access. Install the app only on `l0cky12/Skydocked-reports`.
2. Record the app's client ID and the installation ID. The installation ID is the number at the end of the installation settings URL.
3. Generate a private key in the GitHub App settings. Store it outside the checkout. GitHub supplies PKCS#1. Web Crypto needs PKCS#8.
4. Add your Cloudflare host to the end of [wrangler.toml](wrangler.toml). Replace the example domain with a domain you control.

   ```toml
   [[routes]]
   pattern = "reports.example.com"
   custom_domain = true
   ```

5. Run the local tests above. Deploy in `infra/report-worker` and set the secrets. The Worker returns 503 until you configure it. Pipe the converted key directly to Wrangler.

   ```sh
   npm run deploy
   npx wrangler secret put GITHUB_APP_ID
   npx wrangler secret put GITHUB_APP_INSTALLATION_ID
   openssl pkcs8 -topk8 -nocrypt -in /path/to/downloaded.pem | npx wrangler secret put GITHUB_APP_PRIVATE_KEY
   curl --fail https://reports.example.com/health
   ```

   The health check verifies the settings format. It cannot confirm GitHub access.
6. Set the GitHub Actions repository variable `SKYDOCKED_REPORT_ORIGIN` to the Worker's HTTPS origin, for example `https://reports.example.com`. For a local build, export that variable before building the desktop app. Rebuild after changing it. Leave out the path, query string and credentials.
7. In a test build, open **About Skydocked** and choose **Report a problem**. Send made-up text. Check that the issue arrives once, that its private link opens the log, and that the issue page answers 404 when you are signed out. Close the issue as completed. **My reports**, **Check status** then says **Fixed**.

Deploy the Worker before you release an app that uses it. The release workflow passes the origin into the builds. A build without a valid origin offers **Save report**, **Copy report** and **Open GitHub**. The [user guide](../../docs/troubleshooting.md#report-a-problem) covers both.

## Work through the reports

1. Each new issue has the label `needs-triage`. Reproduce it, or ask for a missing fact if the sender left an email address.
2. To accept it, add the label `accepted` and open a new issue in the main repository that links to it. Do not transfer the report, because the sender could then no longer see its status.
3. Close it as completed when the fix is released. Close a duplicate or a report that you do not plan to fix as not planned. The sender sees **Fixed** or **Closed**.

Once a month, run `node scripts/delete-old-reports.mjs`. It lists the reports that arrived more than 12 months ago. With `--delete` it deletes them for good. The Worker cannot do this, because only the repository owner can delete an issue.

## What the Worker accepts

Send `POST /v1/reports` with `Content-Type: application/json` and a body up to 600 KiB.

```json
{
  "id": "3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10",
  "description": "The tray icon disappears when I wake my laptop.",
  "steps": "Close the lid, wait a minute, open it.",
  "email": "name@example.com",
  "log": "System\n…",
  "diagnostics": {
    "version": "0.2.2-nightly.20261231.115", "package": "appimage", "platform": "linux", "system": "Ubuntu 26.04 LTS",
    "desktop": "GNOME", "session": "wayland", "home": false, "provider": "claude-cli",
    "daemon": "running", "config": "readable", "sandbox": "works"
  }
}
```

Only the ID, a random UUID v4, and the description are required. The description and the steps can each have 4,000 UTF-16 code units, and the log 256 KiB. The [schema](src/report.ts) rejects unknown fields and markup in the facts.

The app and the Worker [check for common credentials](../../app/src/core/bug-report.ts) in the description and the steps. This can miss a secret or reject innocent text. `agentd` cleans the log before the app reads it. The issue shows the words of the user in a code block, with a prefix on each line, so that they cannot run a command or a link.

The log and the email address never go to GitHub, because the Worker could not delete them there. They stay in a Durable Object of their own for 90 days. The issue has a link to them with a random token that the sender never gets. Anyone with that link can open them, so do not share it.

`GET /v1/reports/<id>` answers with the number and `received`, `accepted`, `fixed` or `closed`. The random ID proves who asks. Any other ID gets 404.

| HTTP status | Meaning |
| --- | --- |
| 201 or 200 | The response contains the issue number. A retry returns the original number. |
| 400 or 422 | Correct the input or remove a suspected credential. |
| 409 | The request is pending, the outcome is uncertain, or that ID belongs to different content. |
| 429 | Wait for the interval in `Retry-After` before trying again. |
| 503 | Check the service configuration and GitHub availability. |

## Retries and abuse limits

Each ID has a Durable Object that stores a hash of the report, the token, a retry time and the issue number for 12 months. A concurrent request with the same ID cannot start a second issue. The Worker releases the ID if the request stopped before submission or GitHub rejected the issue. Cloudflare can restore a deleted object for 30 more days.

If GitHub might have created the issue, the Worker keeps the ID. After one minute, an unchanged retry lists the issues since the first attempt and looks for the ID. If the issue is there, the Worker saves its number. If the whole list has no such issue, the Worker files it. If GitHub does not show the list, the sender can try again after another minute.

Anyone can call the Worker. Cloudflare limits each address or IPv6 /64 to five reports and, apart from that, 30 reads per minute per location. These limits are approximate. A shared Durable Object limits new issues across all clients to 100 per UTC hour. Lower `GLOBAL_LIMIT_PER_HOUR` in [wrangler.toml](wrangler.toml) and redeploy to tighten it.

Keep invocation logs off. Avoid logging requests or attaching a log service that captures report bodies. To stop new reports, suspend the GitHub App or remove the Worker secret `GITHUB_APP_PRIVATE_KEY`. To rotate it, install a new key in the Worker before revoking the old one on GitHub.

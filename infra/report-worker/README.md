# Skydocked bug reports

Skydocked's desktop app can post a public issue to [l0cky12/Skydocked](https://github.com/l0cky12/Skydocked/issues) without asking the user to sign in. This Cloudflare Worker holds the GitHub App key. Only the Worker can use it. GitHub shows the app as the issue author.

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

## Enable direct posting

1. Register a GitHub App under the repository owner's account. Turn off webhooks and user authorization. Grant **Issues** read and write access. GitHub adds read-only metadata access. Install the app only on `l0cky12/Skydocked`.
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
7. In a test build, open **About Skydocked** and choose **Report a bug**. Review the diagnostics and use synthetic data. Posting creates a real public issue. Verify the issue author, text and link, then close the test issue. In **My reports**, choose **Check status** and confirm it says **Closed**.

The release workflow passes the origin into the Arch, Debian and AppImage builds. Builds without a valid origin offer **Copy report** and **Open GitHub**. That manual route requires a GitHub account. The [user guide](../../docs/troubleshooting.md#report-a-problem) covers both paths.

## What the Worker accepts

Send `POST /v1/reports` with `Content-Type: application/json` and a body up to 16 KiB.

```json
{
  "id": "3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10",
  "description": "The tray icon disappears when I wake my laptop.",
  "diagnostics": {
    "version": "0.2.0", "node": "24.22.1", "platform": "linux", "arch": "x64",
    "daemon": "running", "config": "readable", "sandbox": true, "errors": 1
  }
}
```

The ID is a random UUID v4. The description must contain 1 to 4,000 UTF-16 code units after trimming. The [schema](src/report.ts) rejects unknown fields. Diagnostics are optional. The desktop sends only the fields shown in the preview. It excludes paths, account data, conversations and log text. The error count covers up to 100 recent log lines.

The desktop and Worker [check for common credentials](../../app/src/core/bug-report.ts) in the description. This can miss a secret or reject innocent text. Users must review their own descriptions. Issue titles come from the first line. Skydocked quotes the description in a code block to prevent active Markdown and prefixes each line to keep commands out of the start of a line.

| HTTP status | Meaning |
| --- | --- |
| 201 or 200 | The response contains the issue number. A retry returns the original number. |
| 400 or 422 | Correct the input or remove a suspected credential. |
| 409 | The request is pending, the outcome is uncertain, or that ID belongs to different content. Search the issues for the report ID. |
| 429 | Wait for the interval in `Retry-After` before trying again. |
| 503 | Check the service configuration and GitHub availability. |

## Retries and abuse limits

Each ID has a Durable Object that stores a hash of the report, a retry time and the issue number for 30 days. A concurrent request with the same ID cannot start a second post. The Worker releases the ID if the request stopped before submission or GitHub rejected the post.

If GitHub might have created the issue, the Worker keeps the ID. After one minute, an unchanged retry searches the public repository for the ID. The search sends only the ID and repository filters. The Worker saves the number if the issue body matches the report. Search indexing delays, edits and GitHub rate limits can prevent a match. The Worker keeps the ID even if the search fails. New IDs and expired records can produce duplicates.

The desktop keeps the last 20 issue numbers in the current profile on this device. It asks the public GitHub API for status only when the user requests it. GitHub can rate-limit these requests. Users can still open the issue link.

Anyone can call the Worker. Cloudflare limits each address or IPv6 /64 to five requests per minute per location. This limit is approximate. A shared Durable Object limits new attempts across all clients to 100 per UTC hour. Lower `GLOBAL_LIMIT_PER_HOUR` in [wrangler.toml](wrangler.toml) and redeploy to tighten it.

Keep invocation logs off. Avoid logging requests or attaching a log service that captures report bodies. To stop new reports, suspend the GitHub App or remove the Worker secret `GITHUB_APP_PRIVATE_KEY`. To rotate it, install a new key in the Worker before revoking the old one on GitHub.

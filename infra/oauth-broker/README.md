# Skydocked OAuth broker

A Cloudflare Worker that lets Skydocked connect to Google, GitHub, Slack and Linear with one click. These providers need a client secret, and a secret inside a desktop app is not secret. The Worker holds the secrets, exchanges the authorization code, and gives the tokens to the app. It has no database, and it stores no user data.

The GitHub App connector uses this Worker when configured. Deploy it separately from Skydocked.

## How a sign-in works

1. Skydocked makes a P-256 key pair and a random `app_state`, and opens `/oauth/github/start` in the browser.
2. The Worker makes a PKCE verifier and sends the browser to GitHub. The verifier stays in an `HttpOnly` cookie. The signed `state` holds the PKCE challenge and what Skydocked asked for.
3. GitHub sends the browser to `/oauth/github/callback`. The Worker checks the `state` and the cookie, and exchanges the code.
4. The Worker encrypts the tokens to Skydocked's public key and sends the browser to Skydocked. Only Skydocked can open them.

## Routes

`:provider` is `google`, `github`, `slack` or `linear`.

### `GET /oauth/:provider/start`

| Parameter | Value |
|---|---|
| `return_to` | `orbit://oauth/callback`, or `http://127.0.0.1:<port>/oauth/callback`. `[::1]` and `localhost` also work. The port must be 1000 to 65535. |
| `app_state` | 22 to 128 base64url characters. Make a new random value for each sign-in. |
| `app_key` | An uncompressed P-256 public key (65 bytes) in base64url. Make a new key pair for each sign-in. |

### `GET /oauth/:provider/callback`

Only the provider calls this route. The browser then goes to `return_to` with these parameters:

| Parameter | Value |
|---|---|
| `provider` | The provider ID |
| `state` | The `app_state` from `/start` |
| `tokens` | After a success: a compact JWE (`ECDH-ES`, `A256GCM`) that contains `{"provider": "...", "token": {...}}`. `token` is the provider's reply, unchanged. |
| `error` | After a failure: `access_denied`, `provider_unavailable`, `provider_error`, or another code from the provider |

If the `state` or the cookie is wrong, the browser stays on the Worker with status 400 and is not sent anywhere.

### `GET /oauth/google/desktop-client`

Answers `{"id": "...", "secret": "..."}`, the Desktop app client that Skydocked signs in to Google with. `npm run build` downloads it when the build has no credentials. This client is separate from `GOOGLE_CLIENT_ID`, which the Worker never gives out.

### `POST /oauth/:provider/refresh`

Send `{"refresh_token": "..."}` as `application/json`.

| Status | Meaning |
|---|---|
| 200 | The provider's reply, unchanged. If it has a new `refresh_token`, save it, because the old one may no longer work. |
| 400 | The provider refused. `error` holds its code. For `invalid_grant`, `bad_refresh_token` or `invalid_refresh_token`, the user must sign in again. |
| 429 | Too many requests. Wait for the time in `Retry-After`. |
| 502 | `provider_unavailable`. Keep the refresh token and try again later. |

### What the app must do

```ts
import { base64url, compactDecrypt } from 'jose';

const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
const appKey = base64url.encode(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)));
const appState = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));

// Open /start in the browser, then read the callback parameters.

if (params.get('state') !== appState) throw new Error('This callback belongs to another sign-in.');
const { plaintext } = await compactDecrypt(params.get('tokens'), keys.privateKey);
```

The `state` check is necessary. Without it, a web page could open `orbit://oauth/callback` with someone else's tokens. Accept each `app_state` once.

## Set up a provider

Register one app for each provider that you want. A provider without credentials answers `503`. Replace `oauth.example.com` with your host.

| Provider | Register at | Callback URL |
|---|---|---|
| Google | [Google Cloud console](https://console.cloud.google.com/auth/clients), type **Web application** | `https://oauth.example.com/oauth/google/callback` |
| GitHub | [GitHub Apps](https://github.com/settings/apps/new) | `https://oauth.example.com/oauth/github/callback` |
| Slack | [Your apps](https://api.slack.com/apps), **OAuth & Permissions** | `https://oauth.example.com/oauth/slack/callback` |
| Linear | [API settings](https://linear.app/settings/api/applications/new) | `https://oauth.example.com/oauth/linear/callback` |

The scopes are in [`src/providers.ts`](src/providers.ts). A caller cannot ask for more. Review them before you register the apps.

- **Google:** Enable the Calendar and Drive APIs, add the scopes to the consent screen, and select **Use this client for an AI-powered agent**. Google reviews apps that use sensitive scopes.
- For GitHub, use the GitHub App registration below. The broker requests no OAuth scopes.
- **Slack:** Add the scopes as user token scopes. Slack's MCP server accepts only Marketplace apps and internal apps.
- **Slack and PKCE:** The Worker sends PKCE and the client secret together, as Slack's MCP metadata describes. If Slack answers `pkce_not_allowed`, PKCE is off for the app. Turning it on makes the app a public client, and only Slack support can undo that.

### Register the GitHub App

1. Set the callback URL in the table above. Keep expiring user access tokens enabled. Leave the setup URL blank and turn off **Request user authorization during installation**. Skydocked authorizes the user first and checks installations through the API.
2. For read access to code, issues, pull requests and workflow runs, grant read-only **Contents**, **Issues**, **Pull requests**, and **Actions** repository permissions. GitHub includes metadata. Grant write permissions only for tools you intend to enable. No webhook or private key is required.
3. To let users install on other accounts, allow installation on any account. Use the app's client ID and client secret for the Worker bindings below. The numeric app ID is different.
4. Deploy the Worker, then [configure the daemon](../../docs/connectors.md#configure-github-for-a-distribution). Never include a client secret in Skydocked.
5. On a test account, select one of two private repositories. Read each through a GitHub tool and check an issue trigger. Only the selected repository should work. Change the selection on GitHub, check again, then uninstall. Confirm Skydocked asks for sign-in after **Check now**.

### Serve the Google Desktop client

Skydocked signs in to Google with a client of the type **Desktop app**. Google requires its secret, and [does not treat it as confidential](https://developers.google.com/identity/protocols/oauth2#installed), because every package contains it. The Worker gives the same client to people who build Skydocked themselves. Set `GOOGLE_DESKTOP_CLIENT_ID` and `GOOGLE_DESKTOP_CLIENT_SECRET` to the values of the [release workflow](../../docs/release-runbook.md#build-skydocked-with-google-sign-in). Never put a **Web application** client there.

## Deploy

You need Node 22.19 or later. Run the commands in this folder.

1. Set `PUBLIC_ORIGIN` in `wrangler.toml` to your host, without a slash at the end.
2. Add a route for the host to `wrangler.toml`. The `workers.dev` address is off, so the Worker has no address without a route.

   ```toml
   [[routes]]
   pattern = "oauth.example.com"
   custom_domain = true
   ```

   Put this block after `[vars]`, not before `workers_dev`.
3. Run `npm ci`, then `npm run deploy`.
4. Set the secrets with `npx wrangler secret put <NAME>`.

To update the Worker of Skydocked itself, skip the first two steps. Run `npm run deploy -- --env production` and add `--env production` to each `wrangler secret` command. A deploy without it turns off the address that Skydocked uses.

| Secret | Value |
|---|---|
| `STATE_SIGNING_KEY` | Required. Use the output of `openssl rand -base64 48`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From Google |
| `GOOGLE_DESKTOP_CLIENT_ID`, `GOOGLE_DESKTOP_CLIENT_SECRET` | Optional. The [Desktop app client](#serve-the-google-desktop-client) for builds from source |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From GitHub |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | From Slack |
| `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET` | From Linear |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Optional. Set both or neither. |

To replace `STATE_SIGNING_KEY`, set a new value. Sign-ins that are open at that moment must start again. Saved tokens keep working.

## Rate limit and Turnstile

Each client address gets 20 requests per minute for each route. An IPv6 `/64` counts as one address. The limit is in `wrangler.toml` and uses the [Cloudflare rate limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Cloudflare counts per location and not exactly, so the limit slows abuse down but is not a quota. People behind one shared address share the limit.

If you set the [Turnstile](https://developers.cloudflare.com/turnstile/) keys, `/start` first shows a page with the Turnstile check. It continues only after Cloudflare accepts the result. If Cloudflare's check is down, sign-ins stop. `/refresh` has no Turnstile check, because no person is there to pass it.

## Security

- **Return targets:** `return_to` must match a fixed pattern. The Worker never parses it as a URL, so a parser difference cannot send tokens elsewhere.
- **State:** The `state` is an HS256 token that is valid for 10 minutes and for one provider. `crypto.subtle.verify` compares the signature in constant time.
- **Browser check:** The callback works only in the browser that has the flow's cookie. An attacker cannot make another person finish the attacker's sign-in.
- **Replay:** The Worker has no memory, so it cannot mark a `state` as used. It clears the cookie, and the provider accepts each code once.
- **Tokens in the redirect:** Another program can register `orbit://` or listen on a local port. It receives only encrypted tokens. A program that starts its own sign-in can still ask the user for access, as with every desktop app.
- **Refresh:** Anyone who has a refresh token can use `/refresh`. This is how refresh tokens work for desktop apps, so Skydocked must keep them in its secret store.
- **Logs:** The Worker logs the provider and an error code, never a token, code, `state` or secret. `wrangler.toml` turns off Cloudflare's request logs, because callback URLs contain authorization codes. Do not turn them on.
- **Provider requests:** The Worker does not follow redirects from token endpoints, because that would send the client secret to another address.

## Develop

```sh
npm ci
npm run typecheck
npm test
cp .dev.vars.example .dev.vars && npm run dev
```

The tests run in the Workers runtime with a mocked network and placeholder secrets. The repository's CI does not run them yet.

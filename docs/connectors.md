# Set up a connector

A connector gives the bots of Orbit the tools of another service. You add and manage connectors in **Connect apps**, in the desktop app. To open it, select **Connect apps** in the sidebar or press Ctrl+Shift+M.
Orbit shows **Connected** only after the service, or its program on this computer, has accepted the sign-in and listed its tools.
[Reference](reference.md#connectors) lists the routes and the limits, and [Design](design.md#connectors) explains which tools ask first and where the keys are kept.

| Service | Ways to sign in | What the bots can do |
| --- | --- | --- |
| GitHub | The sign-in of `gh`, or a personal access token | What the token allows, through the server that GitHub hosts |
| Gmail, Google Calendar, Sheets, Docs, and Sites | The browser, after one setup of agentd | Read and write. Sites can only be listed. |
| Google Gmail, Drive, and Calendar, through the servers that Google hosts | The browser, with your own OAuth client | Read and write |
| Vercel | The sign-in of the `vercel` program, or an access token | Read teams, projects, deployments, and build logs |
| Tailscale | The browser | List the devices in your tailnets, look up names, and check whether Orbit can reach a device |

## GitHub

With `gh`:

1. Run `gh auth login` in a terminal.
2. Select **Connect** next to GitHub. Orbit shows the account that `gh` uses.
3. Select **Use this sign-in**.

With a token:

1. Create a [personal access token](https://github.com/settings/personal-access-tokens/new). Its permissions decide what the bots can reach.
2. Select **Connect** next to GitHub, and paste the token.

## Google

Each Google service in **Connect apps** has its own list of accounts. Select **Connect**, sign in in your browser, and select **Add another account** for the next one.
Before that works, the person who runs `agentd` sets up one OAuth client. Nobody else sees or enters it.

### Set up the OAuth client

1. In the [Google Cloud console](https://console.cloud.google.com), create or select a project.
2. Turn on these APIs: Gmail (`gmail.googleapis.com`), Calendar (`calendar-json.googleapis.com`), Sheets (`sheets.googleapis.com`), Docs (`docs.googleapis.com`), and Drive (`drive.googleapis.com`). Orbit uses Drive to find spreadsheets, documents, and sites.
3. Set up the consent screen with the audience **External**.
4. Under **Audience**, select **Publish app**, so that the publishing status is **In production**. In the status **Testing**, Google ends every sign-in after 7 days.
5. Create an OAuth client of the type **Desktop app**. It needs no redirect address.
6. Give the client to `agentd`, in its environment or in `secrets.json`, and restart it. Never commit these values.

   ```json
   { "GOOGLE_OAUTH_CLIENT_ID": "...", "GOOGLE_OAUTH_CLIENT_SECRET": "..." }
   ```

Google shows **Google hasn't verified this app** at the sign-in, because the app has not been reviewed. Select **Advanced**, then go on. Google allows this for personal use by fewer than 100 people.
Leave every box ticked on the page that lists the permissions.

### What to expect

- One Google account has one sign-in in Orbit, whatever the number of services. When you add a second service, Google may ask you to confirm twice.
- Orbit never asks you to sign in again on a schedule. If Google ends a sign-in, **Reconnect** appears next to the account. This happens when you change the password of an account that uses Gmail, remove Orbit from your Google account, or when an administrator blocks it.
- **Remove** takes the account out of one service. When you remove it from its last service, Orbit deletes the sign-in and revokes it. Google then ends every sign-in of that account to the same Google Cloud project, also those of other programs.
- Every tool asks before it runs. You can change that for one tool in **Settings > Permissions**.

### What Google Sites allows

The new Google Sites has no public API, and the old Sites API works only with classic Sites. Orbit finds sites as files in Google Drive. A Bot can see their names, addresses, owners, and last changes. It cannot read or change the content of a page, and it cannot create or publish a site.

## Gmail, Drive, and Calendar through the servers of Google

This is the older way, and the only one that reaches the content of Google Drive.

Google does not let Orbit sign in without an OAuth client, and Orbit does not include one. The client ID and the client secret go in the form, not in an environment variable.
You can use one client for all three apps. Each app is its own connector, with its own sign-in.

1. In the [Google Cloud console](https://console.cloud.google.com), create or select a project.
2. Turn on the API and the MCP service of each app that you want:

   | App | API | MCP service |
   | --- | --- | --- |
   | Gmail | `gmail.googleapis.com` | `gmailmcp.googleapis.com` |
   | Drive | `drive.googleapis.com` | `drivemcp.googleapis.com` |
   | Calendar | `calendar-json.googleapis.com` | `calendarmcp.googleapis.com` |

3. Set up the consent screen. If its audience is **External**, add your own account as a test user.
4. Under **Data Access**, add the scopes that [Google lists](https://developers.google.com/workspace/guides/configure-mcp-servers) for each app. Leave out `gmail.settings.basic`, which Orbit does not ask for.
5. Create an OAuth client of the type **Web application**, and select **Use this client for an AI-powered agent**. Without that option, Google refuses the requests with `invalid token`.
6. In Orbit, select **Connect** next to Google Workspace. Copy the redirect address from the form to the authorized redirect URIs of the client.
7. Choose the app, paste the client ID and the client secret, and select **Connect**.
8. Sign in on the page that opens in your browser. If the browser cannot return to Orbit, paste the address of the last page into Orbit.

The redirect address contains the port of `agentd`, which is 7717 unless you change `port`. If you change it, add the new address to the client.

## Vercel

With the `vercel` program, which must have the `vercel api` command (version 69.10.0 has it):

1. Run `vercel login` in a terminal.
2. Select **Connect** next to Vercel, then **Use this sign-in**.

With a token:

1. Create an [access token](https://vercel.com/account/settings/tokens). Its scope decides which teams the bots can reach.
2. Select **Connect** next to Vercel, and paste the token.

Vercel also hosts an MCP server with a browser sign-in, at `https://mcp.vercel.com`. It accepts only clients that Vercel has reviewed, or whose client ID is an `https` address that serves a [client ID metadata document](https://vercel.com/docs/agent-resources/vercel-mcp#client-identification-with-cimd).
Orbit has neither, so there is no button for it. If you publish such a document, select **Add** next to **Your own server**, enter that server address, choose **OAuth**, and enter the address of the document as the client ID. This path has not been tested with Vercel.

## Tailscale

You need no key, no OAuth client, and no Tailscale program on this computer.

1. Select **Connect** next to Tailscale, then **Connect** next to **Personal tailnet**.
2. Sign in on the page that opens in your browser. If no page opens, select **Open the page**.
3. Return to Orbit. The account says **Connected**.

Orbit joins your tailnet as a device of its own, with a name such as `orbit-laptop`. Bots reach only what the access rules of your tailnet let that device reach.
If your tailnet approves each new device, the account says **Needs approval** until an admin approves it in the [admin console](https://login.tailscale.com/admin/machines).

To use a second tailnet, select **Add another account**. Bots use the default account unless they name another one. To change it, select **Make default**.
**Remove** signs the device out of the tailnet and deletes its keys from this computer. If Tailscale cannot be reached, Orbit keeps the keys and tries again the next time it starts.

A tailnet that records [network flow logs](https://tailscale.com/kb/1219/network-flow-logs) refuses this device, because Orbit sends no logs to Tailscale.

Earlier versions used an API access token or the Tailscale program. Such a connector asks you to connect an account. You can then revoke the old token in the admin console.

## When a connector stops working

Select **Manage** next to the connector. The page shows the reason.

| Status | What to do |
| --- | --- |
| Needs you to sign in | Select **Sign in**. For a sign-in from a program, run the command that the reason names, then select **Reconnect**. |
| Needs a new token | Paste a new token, and select **Replace token**. If a chat waits for an answer about this connector, answer it or stop the chat first. |
| Could not connect | Fix what the reason names, then select **Reconnect**. |

**Disconnect** deletes the connector and its keys from Orbit. It does not revoke a token at the service, and it does not sign you out of `gh` or `vercel`. For Tailscale, it removes every account, as **Remove** does.

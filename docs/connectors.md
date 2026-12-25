# Set up a connector

A connector gives the bots of Orbit the tools of another service. You add and manage connectors in **Settings > Connectors**, in the desktop app.
Orbit shows **Connected** only after the service, or its program on this computer, has accepted the sign-in and listed its tools.
[Reference](reference.md#connectors) lists the routes and the limits, and [Design](design.md#connectors) explains which tools ask first and where the keys are kept.

| Service | Ways to sign in | What the bots can do |
| --- | --- | --- |
| GitHub | The sign-in of `gh`, or a personal access token | What the token allows, through the server that GitHub hosts |
| Google Gmail, Drive, and Calendar | The browser, with your own OAuth client | Read and write, through the servers that Google hosts |
| Vercel | The sign-in of the `vercel` program, or an access token | Read teams, projects, deployments, and build logs |
| Tailscale | The Tailscale program on this computer, or an API access token | Read the devices in your tailnet |

## GitHub

With `gh`:

1. Run `gh auth login` in a terminal.
2. Select **Connect** next to GitHub. Orbit shows the account that `gh` uses.
3. Select **Use this sign-in**.

With a token:

1. Create a [personal access token](https://github.com/settings/personal-access-tokens/new). Its permissions decide what the bots can reach.
2. Select **Connect** next to GitHub, and paste the token.

## Gmail, Drive, and Calendar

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

With the Tailscale program:

1. Run `sudo tailscale up` in a terminal, if this computer is not in your tailnet yet.
2. Select **Connect** next to Tailscale, then **Use this sign-in**.

This way shows only the devices that this computer can see.

With a token:

1. Create an [API access token](https://login.tailscale.com/admin/settings/keys) in the admin console.
2. Select **Connect** next to Tailscale, and paste the token.

A Tailscale token works for 90 days at most. When it ends, the connector says **Needs a new token**.

## When a connector stops working

Select **Manage** next to the connector. The page shows the reason.

| Status | What to do |
| --- | --- |
| Needs you to sign in | Select **Sign in**. For a sign-in from a program, run the command that the reason names, then select **Reconnect**. |
| Needs a new token | Paste a new token, and select **Replace token**. If a chat waits for an answer about this connector, answer it or stop the chat first. |
| Could not connect | Fix what the reason names, then select **Reconnect**. |

**Disconnect** deletes the connector and its keys from Orbit. It does not revoke a token at the service, and it does not sign you out of `gh`, `vercel`, or Tailscale.

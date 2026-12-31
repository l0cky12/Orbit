# Marketplace browser sign-in

Skydocked #304 adds 24 browser sign-in presets. The app descriptions, categories, MCP URLs, and links to official setup guides are in [the preset catalog](../src/mcp/presets.ts). Select Connect to start sign-in with your default browser. Use Open the sign-in page if the browser does not open. Cancel stops the pending sign-in. Sign in starts a new attempt after cancellation or denial.

## Public evidence

The saved candidate probe found 34 advertised registration endpoints across 38 candidates. An endpoint in OAuth metadata is an advertisement. Providers can still enforce restrictions on the client, redirect URI, grants, region, or account.

The catalog uses current documented endpoints for Atlassian, Datadog, and Airtable. The US endpoints are used for services with regional servers. Intercom documents that loopback redirects are allowed on any port. Other Intercom callback hosts require allowlisting. [Atlassian setup](https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/) · [Datadog setup](https://docs.datadoghq.com/mcp_server/) · [Airtable setup](https://airtable.com/developers/agents/mcp/getting-started) · [Intercom setup](https://developers.intercom.com/docs/guides/mcp)

The installed MCP SDK discovered public OAuth metadata for every enabled preset. With a simulated registration response, Skydocked generated the authorization URL advertised by each provider with S256 PKCE. The public requests were GETs. The check intercepted registration and did not navigate to authorization URLs.

## Vercel

The Vercel preset uses `https://mcp.vercel.com/`. The SDK discovers Vercel's authorization server and registers a public client with the daemon's loopback callback. Vercel accepted registration and displayed **An MCP client** on its sign-in page. This check stopped before account approval.

[Vercel documents](https://vercel.com/docs/agent-resources/vercel-mcp#connecting-to-vercel-mcp) support for reviewed clients and clients with a public metadata document. Verify team approval and tool discovery with a test account before release. Registration alone does not establish that Vercel will authorize the client.

## GitLab

The GitLab preset uses `https://gitlab.com/api/v4/mcp`. GitLab's metadata lists only confidential client methods. A direct test showed that GitLab also accepts Skydocked's public client. Registration with `token_endpoint_auth_method: none` returned 201 and repeated that method, without a client secret. The token endpoint answered a false code and a false refresh token from this client with `invalid_grant`. It answered an unknown client with `invalid_client`. The authorization page asked for a GitLab sign-in. The test stopped there, so no account has approved the client.

## Candidates left out

| Candidates | Reason |
| --- | --- |
| Asana, HubSpot, Kiwi | The saved endpoints did not advertise dynamic registration. Kiwi did not return authorization server metadata. |
| Slack | Slack's endpoint did not advertise dynamic registration. The Slack app token setup still applies. |
| Figma, Hugging Face, Supabase | The authorization server metadata lists confidential client methods. Support for Skydocked's public client has not been established. |
| ClickUp | The docs advertise dynamic registration. The observed grant types omit the refresh grant Skydocked requests at registration. [ClickUp OAuth client setup](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server) |
| Ramp, Square | Their docs describe callback allowlists. Acceptance of Skydocked's callback is unconfirmed. [Ramp redirect allowlist](https://docs.ramp.com/llms-guides/mcp-redirect-whitelist-request.txt) · [Square MCP docs](https://developer.squareup.com/docs/mcp) |
| Zapier | Zapier's setup guides direct unlisted MCP clients to the connection-token flow. [Zapier MCP quickstart](https://docs.zapier.com/mcp/get-started/quickstart) |
| Plaid, Ahrefs | Plaid redirected without serving resource metadata. Ahrefs only advertises the authorization code grant and does not list token endpoint authentication methods. [Plaid setup](https://plaid.com/docs/resources/mcp/) · [Ahrefs setup](https://docs.ahrefs.com/en/mcp/docs/introduction) |

The [MCP Registry](https://registry.modelcontextprotocol.io/) lists the HTTPS endpoints for Canva, Webflow, PayPal and Wiley Scholar Gateway. Skydocked uses the v2 endpoint for Wiley. All four providers advertise public clients and refresh tokens. Tests simulated registration and generated authorization URLs without signing in.

## Verification still needed on a desktop

No provider account completed sign-in. The daemon tests use a local MCP server and temporary Skydocked data. They exercise preset creation, authorization denial, cancellation, retry, callback, and tool discovery. The native bridge tests use a stand-in daemon.

On an approved disposable desktop profile, connect each enabled app with an approved test account. Verify the provider accepts dynamic registration for the actual callback. Record the time from Connect to the OS browser-open request, separately from the time for the provider page to load. Confirm the expected account and region, finish the callback, and check that the app lists tools. Exercise Cancel and denial before retrying. Verify the resulting scopes, refresh behavior where supported, and disconnect. Use the provider's test environment where available.

# Marketplace browser sign-in

Skydocked #304 adds 20 browser sign-in presets. The app descriptions, categories, MCP URLs, and links to official setup guides are in [the preset catalog](../src/mcp/presets.ts). Select Connect to start sign-in with your default browser. Use Open the sign-in page if the browser does not open. Cancel stops the pending sign-in. Sign in starts a new attempt after cancellation or denial.

## Public evidence

The saved candidate probe found 34 advertised registration endpoints across 38 candidates. An endpoint in OAuth metadata is an advertisement. Providers can still enforce restrictions on the client, redirect URI, grants, region, or account.

The catalog uses current documented endpoints for Atlassian, Datadog, and Airtable. The US endpoints are used for services with regional servers. Intercom documents that loopback redirects are allowed on any port. Other Intercom callback hosts require allowlisting. [Atlassian setup](https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/) · [Datadog setup](https://docs.datadoghq.com/mcp_server/) · [Airtable setup](https://airtable.com/developers/agents/mcp/getting-started) · [Intercom setup](https://developers.intercom.com/docs/guides/mcp)

The installed MCP SDK discovered public OAuth metadata for every enabled preset. With a simulated registration response, Skydocked generated the authorization URL advertised by each provider with S256 PKCE. The public requests were GETs. The check intercepted registration and did not navigate to authorization URLs.

## Candidates left out

| Candidates | Reason |
| --- | --- |
| Asana, HubSpot, Kiwi | The saved endpoints did not advertise dynamic registration. Kiwi did not return authorization server metadata. |
| Slack, Vercel | Slack's endpoint did not advertise dynamic registration. The existing Slack app token and Vercel CLI or token setup still apply. |
| Figma, Hugging Face, Supabase | The authorization server metadata lists confidential client methods. Support for Skydocked's public client has not been established. |
| ClickUp | The docs advertise dynamic registration. The observed grant types omit the refresh grant Skydocked requests at registration. [ClickUp OAuth client setup](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server) |
| Ramp, Square | Their docs describe callback allowlists. Acceptance of Skydocked's callback is unconfirmed. [Ramp redirect allowlist](https://docs.ramp.com/llms-guides/mcp-redirect-whitelist-request.txt) · [Square MCP docs](https://developer.squareup.com/docs/mcp) |
| Zapier | Zapier's setup guides direct unlisted MCP clients to the connection-token flow. [Zapier MCP quickstart](https://docs.zapier.com/mcp/get-started/quickstart) |
| PayPal, Plaid, Ahrefs | Endpoint or public-client support needs confirmation. PayPal's setup guide gives a different route than the saved candidate. Plaid's candidate redirected and did not serve resource metadata in the probe. Ahrefs did not advertise token endpoint authentication methods. [PayPal setup](https://developer.paypal.com/ai-tools/mcp-server) · [Plaid setup](https://plaid.com/docs/resources/mcp/) · [Ahrefs setup](https://docs.ahrefs.com/en/mcp/docs/introduction) |
| Canva, Scholar Gateway, Webflow | The candidate URLs advertised registration, but the official setup guides consulted did not confirm the matching URL and flow. The Canva and Webflow developer documentation servers are separate MCP endpoints. [Canva developer server](https://www.canva.dev/docs/apps/dev-mcp-server/) · [Scholar Gateway](https://scholargateway.ai/) · [Webflow developer server](https://developers.webflow.com/mcp/reference/overview) |

## Verification still needed on a desktop

No provider account completed sign-in. The daemon tests use a local MCP server and temporary Skydocked data. They exercise preset creation, authorization denial, cancellation, retry, callback, and tool discovery. The native bridge tests use a stand-in daemon.

On an approved disposable desktop profile, connect each enabled app with an approved test account. Verify the provider accepts dynamic registration for the actual callback. Record the time from Connect to the OS browser-open request, separately from the time for the provider page to load. Confirm the expected account and region, finish the callback, and check that the app lists tools. Exercise Cancel and denial before retrying. Verify the resulting scopes, refresh behavior where supported, and disconnect. Use the provider's test environment where available.

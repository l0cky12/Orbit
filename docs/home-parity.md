# Remote workspace migration checks

This matrix describes explicit remote workspace deployments. See [desktop parity and sync](local-first.md) for ordinary sign-in, which keeps execution on the device.

At desktop and daemon revision `8bc221ac`, opening Boxes on an authenticated private Home returned HTTP 404 and “No such Home endpoint.” for GET requests to `/v1/boxes`, `/v1/boxes/placement` and `/v1/byo-boxes`. Vault and Permissions produced the same reply at `/v1/vault` and `/v1/permissions`. The browser ran the built desktop UI with a simulated native bridge and a disposable private daemon. Direct local routes were registered. The Home gateway rejected the requests before reaching those handlers.

The local implementation still ships. Home added individual operations over time. Examples include subscription sign-in in `bb4b30fc` and `4ce182f3`, API and ACP support in `ed3e9280`, app connections in `fd7761bf` and voice calls in `9809fb65`. The weekly limits added in `6d36be4a` lacked a Home route. The local desktop egress relay handles public internet traffic. Changing its address filtering would leave these API failures in place.

## Coverage

**Integration** means working in a test deployment with real daemon code. **Simulated** means the workflow used a replacement desktop, service or execution environment. **Partial** means only the described subset works. **Restricted** means intentional policy. **Blocked** records an external prerequisite. **Unverified** means no end-to-end result for this deployment. Evidence applies only to the operation named. Managed checks run a test control plane and local box bridge, without a production subscription.

| Feature | Local | Private Home | Managed Home | Root cause | Fix | Test | Evidence |
|---|---|---|---|---|---|---|---|
| General and appearance | Simulated | Simulated | Unverified | Device preferences | Keep desktop storage | Home visuals | Settings opens |
| Providers and model choice | Simulated | Partial, keys and CLI opt-in | Partial, keys and optional CLI | Discovery mixed with account management | Search full directory, name accounts | Provider flow and directory spec | Two simulated accounts, switch, reply and restart |
| Custom ACP | Integration on Linux | Restricted to approved catalog operations | Restricted | Executable and network trust | Pin package, review args, sandbox | Pi check | Live executable, simulated model |
| Voice | Simulated | Partial | Partial | Speech key writes lacked forwarding | Apply API key policy | Gateway and call tests | Routing tested, live service unverified |
| Account and transfer | Integration | Integration | Integration | Existing account ownership | Preserve snapshots and session checks | Home flow and continuity | Two accounts and restart |
| Usage | Integration | Integration | Unverified | Missing limits route | Permit weekly changes, reserve local model selection | Gateway and usage flow | Saved limit read back |
| Bot and chat | Integration | Integration | Integration | Account profile and revision | Preserve conflict detection | Home flow and profile tests | Continued chat and stale edit refusal |
| Memory | Integration | Integration | Integration | Workspace ownership | Preserve scoped reads and writes | Home flow | Moved memory |
| Skills | Simulated | Partial | Unverified | Server catalog and installed files | Keep existing workspace routes | Skills tests and Settings | List response, external installs unverified |
| Boxes | Blocked for live creation | Simulated, opt-in | Through a connector on the owner's network | Host routes absent and loopback links unusable remotely | Allow specific operations, label server, reserve host and Bot | Bot computers test | Synthetic Docker state across restart |
| BYO Cloud | Simulated | Simulated, opt-in | Partial | Separate cloud credentials and endpoints | Separate capability | BYO flow and Home flow | Managed list and simulated lifecycle |
| Permissions | Integration | Integration, writes opt-in | Unverified | Private reads denied | Separate read and write policies | Gateway tests | Read, refusal and validation |
| Vault | Integration, legacy trust | Integration | Integration | Local store participates in Bot tools | Separate encrypted store and client grant | Home flow and gateway tests | Denial, revocation, restart, simulated key consumer |
| Rooms, routines, approvals, reminders | Integration | Partial | Partial | Existing workspace routes | Keep schedule and owner rules | Home flow and browser specs | Routine history and scheduled run, partial remote coverage |
| Apps, connectors, Slack and Google | Simulated | Partial | Unverified | Listed apps have dedicated endpoints | Keep custom server restrictions | Home apps tests | Listed connectors, refusal of custom server execution |
| Library, attachments, Pages, search, notifications | Integration | Partial | Partial | Existing workspace routes and transfer exclusions | Preserve download and stream policy | Gateway tests and Home flow | Compression, stream revocation and move checks |
| Computer Use, Meet, local AI management, local tunnels | Partial | Restricted | Restricted | Desktop or host privileges required | No administrative forwarding | Gateway and route tests | Denied local-only routes |
| Event triggers | Integration | Partial | Partial | Events depend on installation and credentials | Keep test and transfer rules | Home flow | Event routine and prior run |

## Operation ownership and limits

The remote workspace desktop calls the authenticated Home API. The gateway computes support from the deployment and operator flags and checks every request independently. The desktop treats missing capability information as unavailable. Existing provider overviews retain their account policy for compatibility with older versions. The route inventory check requires an explicit local-only or forwarded decision for every infrastructure operation.

The account daemon owns workspace records and provider sessions. Each private server has one owner. Managed requests require the controller's account and box grant. Client-side checks cannot authorize a route. Local paths, sockets and SSH always refer to the execution host. See [upgrade and opt-ins](skydocked-home.md#settings-and-execution-on-home), [provider matrix](home-providers.md), [ACP](home-acp.md), [infrastructure matrix](home-boxes.md), [security boundaries](../SECURITY.md#home-vault) and [decision log](home-decisions.tsv).

The changes do not copy local credentials to Home. Existing accounts stay on the machine that created them. The Home store uses a separate passphrase. The local Vault refuses generic tool substitution. See [device access](vault-parity.md). Custom registries use a local JSON snapshot. Arbitrary remote executable paths, automatic credential injection from Vault and local private-network forwarding remain restricted. Verify any interrupted provisioning on the provider before retrying. The in-process reservation cannot deduplicate requests after host or daemon failure.

## Reproduce

Use the [feature map](feature-map.md) for setup and individual checks. Run these commands sequentially because daemon tests rebuild the same output directory.

```sh
npm run lint:rules
npm test
npm --prefix app run test:home
npm --prefix e2e test -- acp-agent.spec.ts provider-directory.spec.ts
npm run verify:live -- provider-accounts boxes byo-boxes usage vault
SKYDOCKED_CLOUD=/path/to/Skydocked-cloud npm run verify:live -- home
```

For a live ACP handshake use the dedicated prefix in [the Pi check](home-acp.md#reproduce-the-integration-check). For a disposable host use the [infrastructure instructions](home-boxes.md#repeat-the-checks). The private control-plane checkout is required only for the managed flow. Paid model entitlements, live cloud provisioning, hypervisor versions, native packaged desktop and production deployment upgrades remain unverified.

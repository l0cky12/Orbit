# Orbit Cloud control plane

The service behind **Settings > Orbit Cloud**. It keeps accounts, sells plans through Stripe, and runs a limited number of Debian 13 boxes for each customer on Fly.io or Hetzner, with the credentials of the operator.

Nothing deploys it yet. The tests use stand-ins for Stripe, Fly.io and Hetzner, so make one real purchase in Stripe test mode, and one real box, before you sell anything.

**The box image does not accept connection tokens yet.** Its address answers `/connect` with 404 until the image runs the check in [What a box must do](#what-a-box-must-do).

## Run it

You need Node 24, a Stripe account, and a Fly.io organization or a Hetzner project with a DNS zone.

1. Install it, and make the key that signs connection tokens:

	```sh
	npm ci
	openssl genpkey -algorithm ed25519
	```

2. In Stripe, make a product with a recurring price for each plan. In the settings of the customer portal, let customers change their card, cancel, and switch between these prices. **Upgrade** in Orbit opens this portal.
3. In Stripe, add the webhook endpoint `<PUBLIC_ORIGIN>/v1/stripe/webhook` with these events: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.payment_failed`.
4. Write the settings to `.env`, which Git ignores. Put the PEM key between double quotes.
5. Start it behind a proxy that adds TLS:

	```sh
	node --env-file=.env src/main.ts
	```

6. On each computer, set `cloudUrl` in `~/.agentd/config.json` to `PUBLIC_ORIGIN`, and start `agentd` again.

The service lists every wrong setting and stops when one is missing.

| Setting | Default | Meaning |
|---|---|---|
| `PUBLIC_ORIGIN` | required | The `https` address of this service. It is also the issuer of the tokens. |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | Where it listens |
| `DATABASE_PATH` | `control-plane.sqlite` | The SQLite file. Back it up: it links customers to boxes. |
| `CLIENT_IP_HEADER` | | The header in which your proxy puts the address of the client, for the sign-in limit. The proxy must overwrite it. Without it, everyone behind the proxy shares one limit. |
| `CONNECT_SIGNING_KEY` | required | The Ed25519 key from step 1 |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | required | From Stripe |
| `STRIPE_PRICE_STARTER`, `_PRO`, `_TEAM` | required | Price IDs with commas between them. New customers pay the first one. Keep old prices in the list while someone pays them. |
| `BOX_QUOTA_STARTER`, `_PRO`, `_TEAM` | `1`, `3`, `10` | Boxes in each plan |
| `BOX_IMAGE` | required | The public image from `docker/orbit-box-debian13` |
| `BOX_PORT` | `8080` | The port that the box listens on |
| `BOX_PROVIDER` | required | `fly` or `hetzner`. You cannot change it while there are boxes. |
| `FLY_API_TOKEN`, `FLY_ORG` | required for `fly` | An organization token, and the name of the organization |
| `FLY_REGION`, `FLY_MEMORY_MB`, `FLY_VOLUME_GB` | `iad`, `2048`, `10` | The size of a box |
| `HETZNER_API_TOKEN`, `HETZNER_DNS_ZONE` | required for `hetzner` | A token that can write, and a zone in the same project |
| `HETZNER_LOCATION`, `HETZNER_SERVER_TYPE` | `nbg1`, `cx23` | The size of a box |

## What a plan allows

| Subscription in Stripe | Boxes |
|---|---|
| `active`, `trialing` | Run, up to the quota |
| `past_due` | Keep running while Stripe retries the payment. No new ones. |
| `unpaid`, `paused`, `incomplete` | Stop, and keep their files. The customer pays the open invoice in the portal, and cannot buy a second plan. |
| `canceled`, or none | Stop, and keep their files until the customer buys a plan again or deletes the box. |

After a change to a smaller plan, the oldest boxes keep running and the others stop. A box that is being deleted counts until the host has deleted it, and no box starts while another one over the quota refuses to stop. The service asks Stripe about the plan again right before it starts or creates a box. While Stripe does not answer, or when the customer pays a price that no plan here has, nothing starts, and a restart is refused before the box stops.

Checkout takes cards only, because a bank debit can fail days after the boxes started. An account can create 30 boxes a day.

A webhook only says that something changed. The service then reads the subscriptions of that customer from Stripe, so late and repeated events do no harm. When Stripe cannot be read, or a paid price belongs to no plan, it answers 500 and Stripe sends the event again.

Before it creates a box, the service reads the subscriptions again.

The database holds the state of each box. A step that failed is repeated every minute. When the service starts, and every hour, it also reads all subscriptions from Stripe again and checks every box at the host. That finds events that never arrived, and boxes that stopped on their own.

## Routes

Errors are `{error, message}`. Every route from `/v1/account` down, except the webhook, needs `Authorization: Bearer <session token>`.

| Route | Body | Answer |
|---|---|---|
| `POST /v1/accounts`, `POST /v1/sessions` | `{email, password}` | `{token, account}`. The token is valid for 90 days. |
| `DELETE /v1/sessions/current` | | Signs out |
| `GET /v1/account` | | The plan, the quota and the boxes |
| `POST /v1/billing/checkout` | `{plan}` | `{url}` of a payment page |
| `POST /v1/billing/portal` | | `{url}` of the customer portal |
| `POST /v1/boxes` | `{name}` | 202 and the account. 409 over the quota, 402 without a paid plan. |
| `POST /v1/boxes/:id/restart`, `DELETE /v1/boxes/:id` | | 202 and the account |
| `POST /v1/boxes/:id/connect` | | `{url, token, expiresAt}` |
| `POST /v1/stripe/webhook` | A signed Stripe event | |
| `GET /.well-known/jwks.json` | | The public key for connection tokens |
| `GET /healthz` | | `{status}` |

## What a box must do

A client opens `<url>/connect#token=<token>`, or sends the token as a Bearer token. The browser does not send the part after `#`, so the page at `/connect` must post it to the box.

The token is a JWT, signed with Ed25519. It names one box, ends after 120 seconds, and must work only once, because the desktop app passes the address to the browser as an argument that other programs of the same user can read. `connectVerifier` in `src/connect-token.ts` checks all of it. Make it once, when the box starts. It refuses tokens for the first 5 seconds, because it cannot know whether an earlier run already accepted them:

```ts
const verify = connectVerifier({
  keys: createRemoteJWKSet(new URL('/.well-known/jwks.json', process.env.ORBIT_CLOUD_ISSUER)),
  issuer: process.env.ORBIT_CLOUD_ISSUER,
  boxId: process.env.ORBIT_BOX_ID,
});
await verify(token);
```

The box then gives the client its own session. It gets `ORBIT_BOX_ID`, `ORBIT_BOX_PORT`, `ORBIT_BOX_TOKEN` and `ORBIT_CLOUD_ISSUER` as environment variables. `ORBIT_BOX_TOKEN` is the token of the `agentd` inside. The control plane makes it and keeps no copy.

## Hosts

On Fly.io, each box is an app with one Machine and one volume. A stopped box costs only its volume, and nothing but this service can start it.

On Hetzner, each box is a server behind Caddy, with a name in your DNS zone. **Hetzner bills a stopped server in full**, so an ended plan costs you money until the customer deletes the box.

A new host needs the four methods of `BoxProvider` in `src/provider.ts`. Each one must be safe to repeat, and must resolve only when the host is done.

`src/providers/fly.ts` and `src/providers/hetzner.ts` start the image of `docker/orbit-box-debian13` with its own user, folders and start script. When that image changes, change them too.

## What is missing

- Nobody can reset a password, and email addresses are not verified.
- The database is SQLite, so run one instance.
- Boxes of an ended plan are never deleted. Decide how long you keep them.
- The iPhone app has no Orbit Cloud page. The routes above are enough to build one.

## Check it

```sh
npm run typecheck && npm test
```

`npm run verify:live -- cloud`, from the root of the repository, starts this service with stand-ins for Stripe and Fly.io, and clicks through the page in Settings.

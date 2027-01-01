# Skydocked telemetry Worker

This Cloudflare Worker accepts crash and health reports from people who turned them on in Skydocked.
It checks each report against a strict schema, removes text that could identify a person, and stores the rest in [Workers Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/).

Skydocked does not send reports yet, and nothing deploys this Worker. The desktop settings already save the choice, as the install id in `prefs.telemetryId`. Without that id, reports are off.

## Opt-in model

Reports are off until the user turns them on. The app must follow these rules:

- Ask first, and send nothing before the user agrees. This includes crashes that happened before that moment.
- Make a random version 4 UUID as the install id when the user agrees. Do not derive it from the user or the hardware, and do not use the id that the update Worker receives.
- Delete the install id when the user turns reports off. Make a new one if the user turns them on again.
- Send `"opted_in": true` in every report. The Worker refuses a report without it, so a client that never asked for consent fails.
- Remove personal data before sending. The Worker removes it again only as a second check.

The Worker cannot verify that the user agreed. `opted_in` is a statement by the app.

## Endpoints

### `POST /v1/telemetry`

Send one report as `application/json`, up to 16 KiB.

```json
{
	"event": "crash",
	"opted_in": true,
	"install_id": "3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10",
	"app_version": "1.2.0",
	"os": "linux",
	"arch": "x86_64",
	"uptime_seconds": 3600,
	"error_class": "TypeError",
	"stack": [
		{ "function": "readConfig", "file": "config.ts", "line": 42 },
		{ "function": "skydocked::agent::{{closure}}", "file": "agent.rs", "line": 7 }
	]
}
```

| Field | Rule |
| --- | --- |
| `event` | `crash` or `health` |
| `opted_in` | `true` |
| `install_id` | A version 4 UUID |
| `app_version` | `1.2.0`, or a prerelease such as `1.2.0-beta.3`. The label must be `alpha`, `beta`, or `rc`. |
| `os` | `linux`, `macos`, or `windows` |
| `arch` | `x86_64` or `aarch64` |
| `uptime_seconds` | A whole number, 0 or more |
| `error_class` | Only for `crash`. 1 to 256 characters. |
| `stack` | Only for `crash`. Up to 16 frames. It can be empty. |
| `stack[].function` | 1 to 256 characters. Write `Class::method`, because the Worker redacts a name with a dot. |
| `stack[].file` | Optional. 1 to 256 characters. The Worker keeps only the file name. |
| `stack[].line` | Optional. A whole number, 1 or more. |

Every field is required unless the table says otherwise. An unknown field makes the whole report fail.

| Status | Meaning |
| --- | --- |
| `202` | The Worker accepted the report. The body is empty. |
| `400` | The report is wrong. `error` is `invalid_json`, `invalid_report`, `unknown_field`, or `invalid_<field>`. |
| `413` | The body is larger than 16 KiB. |
| `415` | The content type is not `application/json`. |
| `429` | Too many reports. Wait for the time in `Retry-After`. |
| `500` | The Worker failed. |
| `503` | `INSTALL_ID_SALT` is missing or too short. The Worker stores nothing. |

An error never quotes the report. Do not send a report again after a `400`, `413`, or `415`, because it will fail again.

### `GET /health`

The status is `200` when the Worker is ready, and `503` when `INSTALL_ID_SALT` is missing or too short.

## What the Worker stores

Each report becomes one row in the `orbit_telemetry` dataset:

| Column | Content |
| --- | --- |
| `timestamp` | The time of arrival, from Cloudflare |
| `index1` | The install bucket, `0` to `1023` |
| `blob1` | `event` |
| `blob2` | `app_version` |
| `blob3` | `os` |
| `blob4` | `arch` |
| `blob5` | `error_class` after redaction, or an empty string for `health` |
| `blob6` | The stack signature after redaction, one frame per line, or an empty string for `health` |
| `double1` | `uptime_seconds` |

The Worker does not store the install id, its hash, the client address, the country, or any request header.

### Redaction

`error_class`, `function`, and `file` are the only fields that can hold free text. The Worker keeps a value only when it has the shape of a name in code, and stores `[redacted]` otherwise.

- A name has letters, digits, `_`, and `$`, with `::` between its parts. Emails, IPv4 addresses, hostnames, URLs, paths, and sentences do not have this shape.
- A file must end in a JavaScript, TypeScript, or Rust extension. The Worker drops its folders, so a user name in a path is lost.
- Some secrets have the shape of a name. The Worker also redacts known token prefixes, IPv6 addresses, and names with more digits than code uses.

This check cannot recognize a single plain word. If the app sends `alice` as a function name, the Worker stores it. The app must take names only from its own code.

### Install buckets

The Worker computes `HMAC-SHA-256(INSTALL_ID_SALT, "<UTC month>:<install id>")`, and stores the first 32 bits modulo 1024.

- One install has the same bucket for a calendar month, so you can count installs without counting one twice.
- Each month moves the install to an unrelated bucket, so the bucket does not connect its reports across months.
- Without the salt, nobody can compute the bucket of a known install id.

A bucket hides an install only among the others in it. While fewer than about 1,000 installs report in a month, many buckets hold one install. Someone who can query the dataset can then see which reports of that month probably came from the same install, but not whose install it is.

### Retention

Analytics Engine [keeps data for three months](https://developers.cloudflare.com/analytics/analytics-engine/limits/#data-retention) and then deletes it. The Worker has no other storage.
You cannot delete the rows of one install earlier, because no row identifies it. When a user turns reports off, new reports stop and the old rows expire.

### Logs

The Worker logs an error code or the name of an unexpected error. It never logs a report, an address, or an install id.
`wrangler.toml` turns off Cloudflare's invocation logs, because they record details of each request. Do not turn them on, and do not add Logpush or a tail Worker that collects requests.

## Rate limit

Each client address can send 30 reports per minute. An IPv6 `/64` counts as one address. Refused reports count too.
The address goes only to the [Cloudflare rate limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), as the key of the counter.
Cloudflare counts per location and not exactly, so the limit slows abuse down but is not a quota. People behind one shared address share the limit.

Anyone can send a false report, because an app cannot keep a secret that proves its identity. Treat the numbers as a signal, not as proof.

## Deploy

You need Node 22.19 or later, and a Cloudflare account with Analytics Engine. Run the commands in this folder.

1. Add a route for your host to the end of `wrangler.toml`. The `workers.dev` address is off, so the Worker has no address without a route.

	```toml
	[[routes]]
	pattern = "telemetry.example.com"
	custom_domain = true
	```

2. Install the dependencies, run the checks, and deploy. Cloudflare creates the dataset at the first report.

	```sh
	npm ci
	npm run typecheck
	npm test
	npm run deploy
	```

3. Set the secret. Until then, the Worker answers `503`.

	```sh
	openssl rand -base64 48 | npx wrangler secret put INSTALL_ID_SALT
	```

4. Check that the Worker is ready.

	```sh
	curl https://telemetry.example.com/health
	```

| Secret | Value |
| --- | --- |
| `INSTALL_ID_SALT` | Required. At least 32 random characters. Do not save a copy, because nothing else needs it. |

If you replace the salt, every install gets a new bucket. Replace it at the start of a month, or that month counts installs twice.

## Query the reports

Use the [SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) with a token that has the `Account Analytics Read` permission. This query lists the crashes of the current month that reached the most buckets:

```sql
SELECT
	blob2 AS app_version,
	blob5 AS error_class,
	blob6 AS stack,
	SUM(_sample_interval) AS reports,
	COUNT(DISTINCT index1) AS buckets
FROM orbit_telemetry
WHERE blob1 = 'crash' AND timestamp >= toStartOfMonth(now())
GROUP BY app_version, error_class, stack
ORDER BY buckets DESC
LIMIT 20
```

Keep every bucket count inside one UTC month, because the buckets change with the month.

Two installs can share a bucket, so `buckets` is lower than the number of installs. Estimate the installs with `-1024 * ln(1 - buckets / 1024)`. By the formula for linear counting, the standard error is about 3% at 1,000 installs and 7% at 5,000.
If more installs than that report, raise `BUCKETS` in [`src/install.ts`](src/install.ts) at the start of a month.

## Develop

```sh
npm ci
npm run typecheck
npm test
cp .dev.vars.example .dev.vars && npm run dev
```

The tests run in the Workers runtime with a placeholder salt. The repository's CI does not run them yet.

`npm run dev` accepts reports but does not keep them, because Wrangler has no local Analytics Engine.

```sh
curl -i http://localhost:8787/v1/telemetry \
	-H 'content-type: application/json' \
	-d '{"event":"health","opted_in":true,"install_id":"3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10","app_version":"1.2.0","os":"linux","arch":"x86_64","uptime_seconds":3600}'
```

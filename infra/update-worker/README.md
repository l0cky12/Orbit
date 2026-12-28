# Skydocked update Worker

This Cloudflare Worker answers Skydocked's update checks.
It reads one manifest per channel from R2, and tells each install whether an update applies.
You control a rollout, a kill switch, and a rollback by changing that manifest. None of them needs a deploy.

The Worker does not store packages. The manifest links to them, for example on GitHub Releases.

## Endpoints

### `GET /:channel/:target/:arch/:current_version`

This is the [dynamic update server](https://v2.tauri.app/plugin/updater/#dynamic-update-server) format of Tauri 2.

| Part | Accepted values |
| --- | --- |
| `channel` | `stable` or `beta`, in upper or lower case |
| `target` | The operating system from Tauri, such as `linux` |
| `arch` | The architecture from Tauri, such as `x86_64` |
| `current_version` | The installed semantic version |
| `?bundle_type=` | Optional. The package type from Tauri, such as `deb` or `appimage` |

Skydocked ships two packages for `linux-x86_64`, so its endpoint must send `bundle_type`:

```text
https://<worker host>/stable/{{target}}/{{arch}}/{{current_version}}?bundle_type={{bundle_type}}
```

An install identifies itself for staged rollouts in one of these ways. The first one present wins.

| Value | Header | Query parameter |
| --- | --- | --- |
| A bucket from 0 to 99 | `X-Orbit-Bucket` | `bucket` |
| A stable install id, 1 to 128 letters, digits, or `_ . : -` | `X-Orbit-Install-Id` | `install_id` |

For each value, the header wins over the query parameter.
Prefer a header, because request logs contain the URL. Use a random UUID as the install id, and do not derive it from the user or the hardware.

| Status | Meaning |
| --- | --- |
| `200` | An update applies. The body has `version`, `notes`, `pub_date`, `url`, and `signature`. |
| `204` | No update applies. |
| `400` | A value is malformed. `error` names it. |
| `404` | The path or the channel does not exist. |
| `405` | The method is not `GET`. |
| `503` | The manifest is broken, or R2 did not answer. The Worker offers nothing. |

Every `200` and `204` says why in the `X-Orbit-Decision` header:

| `X-Orbit-Decision` | Reason |
| --- | --- |
| `offer` | The update applies. |
| `unpublished` | The channel has no manifest. |
| `killed` | The kill switch is on. |
| `current` | The installed version is the same or newer. |
| `no-build` | The release has no package for this platform. |
| `held` | The install is outside the rollout. |

### `GET /health`

The response lists each channel as `live`, `killed`, `unpublished`, or `broken`.
The status is `503` when a manifest is broken or R2 does not answer, and `200` otherwise.

## Manifest format

The Worker reads `channels/stable.json` and `channels/beta.json` from the bucket.
A manifest is Tauri's static `latest.json` with two more fields, `killed` and `rollout`:

```json
{
	"killed": false,
	"rollout": 10,
	"version": "1.2.0",
	"notes": "Faster start.",
	"pub_date": "2026-12-20T10:00:00Z",
	"platforms": {
		"linux-x86_64-deb": {
			"url": "https://github.com/l0cky12/grok-bot-clone/releases/download/v1.2.0/Skydocked_1.2.0_amd64.deb",
			"signature": "<content of Skydocked_1.2.0_amd64.deb.sig>"
		}
	}
}
```

| Field | Rule |
| --- | --- |
| `killed` | Required. When it is `true`, the Worker ignores every other field. |
| `rollout` | Required. A whole percentage from 0 to 100. |
| `version` | Required. A semantic version. |
| `notes` | Optional. The default is an empty string. |
| `pub_date` | Required. An RFC 3339 date and time, with seconds and a time zone. |
| `platforms` | Required. The Worker looks for `<target>-<arch>-<bundle_type>`, then for `<target>-<arch>`. |
| `url` | Required for each platform. It must use `https`. |
| `signature` | Required for each platform. The content of the `.sig` file that `tauri signer sign` writes. |

The signatures cover the packages. The manifest itself is not signed, so anyone who can write to the bucket controls what the Worker offers.
The app is the check on that. It installs a package only if the signature matches the public key inside the app.
Sign with `--app-version`, and set `requireSignedVersion` in the updater configuration of the app. The app then also refuses an old package that a manifest presents as a new version.

## Deploy

You need Node 22.19 or later, `jq`, and a Cloudflare account with R2.
Run every command in this file from `infra/update-worker/`.

1. Install the dependencies, and sign in.

	```sh
	npm ci
	npx wrangler login
	```

2. Create the bucket. Do this once. Keep the bucket private, because only the Worker reads it.

	```sh
	npx wrangler r2 bucket create orbit-updates
	```

3. Run the checks, and deploy.

	```sh
	npm run typecheck
	npm test
	npm run deploy
	```

4. Check the Worker at the URL that `wrangler` prints. Both channels are `unpublished`.

	```sh
	export WORKER=https://orbit-update-worker.<your subdomain>.workers.dev
	curl "$WORKER/health"
	```

Before you put the address in the app, add a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). Installed apps keep the address they shipped with.

## Publish a release

Start from the signed `latest.json` of the release. Publish the packages first, because installs download them as soon as the manifest is live.

1. Set the channel and the version, and add the two fields.

	```sh
	export CHANNEL=stable VERSION=1.2.0
	jq '. + {killed: false, rollout: 1}' latest.json > manifest.json
	```

2. Keep a copy under `releases/`. A rollback uses it.

	```sh
	npx wrangler r2 object put "orbit-updates/releases/$VERSION.json" --file manifest.json --remote
	```

3. Put the manifest live.

	```sh
	npx wrangler r2 object put "orbit-updates/channels/$CHANNEL.json" --file manifest.json --remote
	```

4. Check that the channel is `live`, and that bucket 0 gets an `offer`.

	```sh
	curl "$WORKER/health"
	curl -i "$WORKER/$CHANNEL/linux/x86_64/0.0.1?bundle_type=deb&bucket=0"
	```

## Widen a staged rollout

Go through 1%, 10%, 50%, and 100%. Look for problems before each step.

```sh
npx wrangler r2 object get "orbit-updates/channels/$CHANNEL.json" --pipe --remote > live.json
jq '.rollout = 10' live.json > manifest.json
npx wrangler r2 object put "orbit-updates/channels/$CHANNEL.json" --file manifest.json --remote
```

An install gets the update when its bucket is below `rollout`. The bucket of an install id is the first 32 bits of its SHA-256 hash, modulo 100.
The bucket never changes, so an install that is in at 1% is still in at 10%. It also means that the same installs go first in every release.

An install that sends no bucket and no install id gets the update only at 100%.

## Stop a release with the kill switch

```sh
echo '{"killed": true}' > killed.json
npx wrangler r2 object put "orbit-updates/channels/$CHANNEL.json" --file killed.json --remote
```

The next check on that channel gets `204`. The Worker reads R2 on every check, R2 serves the new object at once, and no cache may keep an offer.
Confirm that `/health` shows `killed`.

The kill switch does not reach an install that already received the offer. To stop those downloads too, remove the packages from where you host them.

## Roll back

A rollback has two parts, because Tauri installs only a version that is newer than the installed one.

1. Turn on the kill switch.

2. For installs that did not update yet, restore the last good release.

	```sh
	export GOOD=1.1.0
	npx wrangler r2 object get "orbit-updates/releases/$GOOD.json" --pipe --remote > good.json
	jq '.rollout = 100' good.json > manifest.json
	npx wrangler r2 object put "orbit-updates/channels/$CHANNEL.json" --file manifest.json --remote
	```

3. For installs that already have the bad release, build the good code again with a higher version, such as 1.2.1. Publish it as a new release.

To roll back the Worker itself, run `npx wrangler rollback`.

## Caching

| Answer | `Cache-Control` |
| --- | --- |
| `200` | `no-store`, so that a cached offer cannot outlive the kill switch |
| `204` with `held` | `private, max-age=<300 to 600>`, because it depends on the bucket |
| Every other `204` | `public, max-age=<300 to 600>` |
| An error, or `/health` | `no-store` |

The Worker picks a random `max-age` for each answer, so that caches do not all expire together.
A wider rollout or a new release can therefore take up to 10 minutes to pass a cache.

The Tauri updater does not cache answers or read `Cache-Control`. The app must add its own random delay to its check timer.

## Develop

`npm run dev` starts the Worker with a local, empty R2 bucket. To fill that bucket, use the commands above with `--local` in place of `--remote`.

`npm test` runs the tests inside the Workers runtime, also with a local bucket.

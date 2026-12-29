#!/usr/bin/env bash
# Fails when a layer of an image holds a secret or a private file: scripts/check-box-image.sh <image>
# It reads each layer by itself, because a file that a later layer deletes is still in a published image.
set -euo pipefail

readonly IMAGE=${1:?usage: check-box-image.sh <image>}
readonly GITLEAKS=ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f # v8.30.1
readonly PRIVATE='(^|/)(\.env(\.[^/]*)?|\.netrc|\.npmrc|\.git-credentials|\.bash_history|id_(rsa|dsa|ecdsa|ed25519)|secrets(\.[^/]*)?\.json|[^/]*\.(key|p12|pfx|jks|keystore|sqlite))$|(^|/)(\.git|\.ssh|\.aws|\.docker|\.agentd)/.'
# npm brings a settings file of its own.
readonly PUBLIC='^usr/local/lib/node_modules/npm/\.npmrc$'

work=$(mktemp -d)
trap 'chmod -R u+rwX "$work"; rm -rf "$work"' EXIT
mkdir "$work/image" "$work/layers"
docker save "$IMAGE" | tar -x -C "$work/image"
jq -r '.[0].Layers[]' "$work/image/manifest.json" >"$work/list"
# Debian and Node publish these files with keys, or with text that looks like one.
cat >"$work/gitleaks.toml" <<'TOML'
[extend]
useDefault = true
[[allowlists]]
paths = ['/etc/chromium\.d/apikeys$', '/usr/local/include/node/v8-internal\.h$', '/usr/lib/[^/]+/perl/[^/]+/CORE/']
TOML

failed=0
number=0
while read -r layer; do
  number=$((number + 1))
  tar -tf "$work/image/$layer" >"$work/files"
  if grep -E "$PRIVATE" "$work/files" | grep -vE "$PUBLIC"; then
    echo "layer $number holds the private files above" >&2
    failed=1
  fi
  mkdir "$work/layers/$number"
  tar -x -C "$work/layers/$number" --no-same-owner --exclude='dev/*' -f "$work/image/$layer"
done <"$work/list"
((number > 0)) || { echo "$IMAGE has no layers to check" >&2; exit 1; }
chmod -R u+rwX "$work/layers"

docker run --rm --network none --user "$(id -u)" --volume "$work:/work:ro" "$GITLEAKS" \
  dir /work/layers --config /work/gitleaks.toml --no-banner --redact --verbose --max-target-megabytes 5 --log-level error || failed=1
((failed == 0)) && echo "$IMAGE: $number layers hold no secret and no private file"
exit "$failed"

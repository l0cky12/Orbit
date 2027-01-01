#!/usr/bin/env bash
# Opt in on Linux x86_64 after npm ci and npm run build. Optionally pass a cached copy of the pinned binary.
# No application credentials are needed. The model is a local HTTP fixture. No other network is available during the test.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ -f dist/main.js ]] || { echo 'Run npm run build first.' >&2; exit 1; }
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'This OpenCode release requires Linux x86_64.' >&2; exit 1; }
cache=${XDG_CACHE_HOME:-"$HOME/.cache"}
mkdir -p "$cache"
work=$(mktemp -d "$cache/acp-opencode.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
if [[ $# -eq 0 ]]; then
  curl -fsS --max-time 120 https://registry.npmjs.org/opencode-linux-x64/-/opencode-linux-x64-1.19.6.tgz -o "$work/agent.tgz"
  expected='SUQS023u46+2+wMUej1Cm8VSFpHUd2c6cO4m2r7suRaCgrdIjR1iXr7ebl31xb/gHzaYS65xnj1fxRqHpzhU1A=='
  [[ $(openssl dgst -sha512 -binary "$work/agent.tgz" | openssl base64 -A) == "$expected" ]]
  tar -xOzf "$work/agent.tgz" package/bin/opencode > "$work/opencode"
else
  cp -- "$1" "$work/opencode"
fi
printf '%s  %s\n' aab0a58cd7fc5a1f17495b76c08e79989d331653d8b63156aca2f6e9e36d1173 "$work/opencode" | sha256sum --check --status
chmod 500 "$work/opencode"

test_bin=$(cargo test --manifest-path src-tauri/Cargo.toml --locked -j2 --test acp_opencode --no-run --message-format=json-render-diagnostics |
  jq -r 'select(.target.name == "acp_opencode" and .executable) | .executable')
[[ -x "$test_bin" ]]
# A separate network namespace prevents the agent from reaching even another service on the host's loopback.
# The daemon still launches the agent in its regular, narrower ACP sandbox.
bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL --clearenv \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --ro-bind /etc/passwd /etc/passwd --ro-bind /etc/group /etc/group --ro-bind /etc/hosts /etc/hosts \
  --ro-bind /etc/ld.so.cache /etc/ld.so.cache --ro-bind /etc/ssl/certs /etc/ssl/certs \
  --proc /proc --dev /dev --tmpfs /tmp --dir /tmp/profile --setenv HOME /tmp/profile \
  --ro-bind "$(command -v node)" /runtime/node --setenv PATH /runtime:/usr/bin:/bin \
  --ro-bind "$PWD/dist" /repo/dist --ro-bind "$PWD/node_modules" /repo/node_modules --ro-bind "$PWD/package.json" /repo/package.json \
  --ro-bind "$PWD/scripts/verify/acp-services.mjs" /repo/scripts/verify/acp-services.mjs \
  --ro-bind "$work/opencode" /opt/acp/opencode --ro-bind "$PWD/scripts/verify/acp-opencode.mjs" /opt/acp/opencode.mjs \
  --ro-bind "$test_bin" /test --chdir /repo -- /test --ignored --nocapture

#!/usr/bin/env bash
# Linux, Node 24, Rust 1.98. After npm ci && npm run build, from the repository root:
# bash scripts/bench-routines.sh 100 105 6 <original-ref> <sync-batch-ref> HEAD
# Builds only the desktop modules needed by Client::routines, without the Tauri UI.
set -euo pipefail
fixture=("$1" "$2" "$3")
shift 3
tmp=$(mktemp -d "$PWD/node_modules/.routine-bench-XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/src"
cat > "$tmp/src/main.rs" <<'RS'
#![allow(dead_code)]
mod agentd;
mod providers;
mod routines;
mod store;

use std::{io::BufRead, path::PathBuf, time::Instant};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let home = PathBuf::from(std::env::args().nth(1).unwrap());
    let endpoint = agentd::benchmark_endpoint(&home);
    let (_tx, rx) = tokio::sync::watch::channel(agentd::Link::Connected(endpoint));
    let client = agentd::Client::new(rx, store::Sessions::open(home.join("sessions.json")).unwrap());
    for line in std::io::stdin().lock().lines() {
        line.unwrap();
        let start = Instant::now();
        let listing = client.routines().await.unwrap();
        let ms = start.elapsed().as_secs_f64() * 1000.;
        println!("{ms} {}", serde_json::to_string(&listing).unwrap());
    }
}
RS
pairs=()
for ref in "$@"; do
  build="$tmp/$(git rev-parse --short "$ref")"
  mkdir "$build"
  git archive "$ref" src packages tsconfig.json tsconfig.build.json package.json src-tauri/{Cargo.toml,Cargo.lock,src} | tar -x -C "$build"
  node_modules/.bin/tsc -p "$build/tsconfig.build.json"
  cp "$build/src-tauri/src/"{agentd,providers,routines,store}.rs "$tmp/src/"
  echo 'pub fn benchmark_endpoint(home: &Path) -> Endpoint { Endpoint::read(home).unwrap() }' >> "$tmp/src/agentd.rs"
  cp "$build/src-tauri/Cargo.lock" "$tmp/"
  {
    printf '[package]\nname="routine-bench"\nversion="0.1.0"\nedition="2024"\n[dependencies]\n'
    grep -E '^(serde|serde_json|rustix|reqwest|tempfile|tokio|url) =' "$build/src-tauri/Cargo.toml"
  } > "$tmp/Cargo.toml"
  target=${CARGO_TARGET_DIR:-"$tmp/target"}
  cargo build --release --manifest-path "$tmp/Cargo.toml" --target-dir "$target"
  cp "$target/release/routine-bench" "$build/client"
  pairs+=("$build/dist/main.js" "$build/client")
done
flock /tmp/orbit-hunt.lock node scripts/bench-routines.mjs "${fixture[@]}" "${pairs[@]}"

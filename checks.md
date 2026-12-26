# Checks for feat/vault-ux-upgrade

Every secret in these files and pictures is made up.

At `cffa6b4`:

| Check | Result |
|---|---|
| `npx vitest run` in two shards | 1236 passed, 2 skipped |
| `npm run typecheck`, `npm run lint` | exit 0 |
| `npm run lint:rules` | 339 passed |
| `npm run verify:live -- vault` | passed, steps below |

At `d26b7d6`, one daemon fix earlier:

| Check | Result |
|---|---|
| `npm run verify:live` | 13 of 13 flows passed |
| `app`: typecheck, build, `node --test` | 433 passed |
| `tools/visual/interact.mjs` | 73 of 73 |
| `tools/visual/saving.mjs` | 278 of 280. The two that open the page over plain HTTP from another computer also fail on an untouched checkout of the base on this machine |
| `apps/mobile`: typecheck, `npm test`, `npm run test:live` | 333 and 15 passed |
| `cargo test --test settings_vault` | 3 passed |

Before the review fixes, at `1358491`: `cargo test` 195 passed, `cargo clippy` and `cargo fmt --check` clean.

## End to end, with real daemons

```
PASS vault
  ok   Settings shows an empty Vault
  ok   a .env file is previewed and saved, without its blank and its setting
  ok   a 1Password CSV is previewed and saved, without the row that has no password
  ok   the login shows the 2FA code that RFC 6238 gives for this moment
  ok   a Bot uses the key, the password and the code with no approval, and reads none of them back
  ok   the encrypted backup opens on a new Orbit with its passphrase only
  ok   no file, log or answer holds a secret, and neither does the page
  ok   the page reported no error
  ok   agentd shuts down and logged no error that the flow did not cause
```

The backup step also sends a wrong passphrase to the empty second Orbit. It is refused, and no Vault file appears there.

## Pictures

- `desktop-*`: the built page in Chromium, against a real daemon. `desktop-test-key-light` uses the simulated data of the page.
- `iphone-*`: the phone screens drawn by react-native-web in Chromium at 393x852, against a real daemon. They are not simulator pictures, because this machine has no Mac. Icons, the file picker, the clipboard and the share sheet are stand-ins.
- Not captured: the Tauri window, the Vault row in the iPhone settings, and anything that only iOS draws.

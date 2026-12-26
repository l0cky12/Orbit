# Checks at b35f1f9, in an isolated clone

| Check | Result |
|---|---|
| typecheck, lint, lint:rules | pass (336 rules tests) |
| npm test | 1189 passed, 3 skipped |
| app: build, test | 409 unit tests, 73 + 280 + 5 browser checks |
| apps/mobile: typecheck, test, test:live | 329 + 15 passed |
| verify:live | 11 of 11 flows |
| cargo fmt, clippy -D warnings, cargo test | pass |

The iPhone pictures are the real component drawn by react-native-web in Chromium at 393 px, with stand-ins for the native icon, haptics, blur and glass modules. They are not from a device.

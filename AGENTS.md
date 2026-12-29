# Instructions for agents

## Launch a preview build

Use `scripts/skydocked-test-build.sh` to run an Arch package from the **Package** workflow. The `orbit-desktop` artifact contains the same script. For a build without it, take the script from `main`.

Do not write your own launcher, and do not paste a copy of the script into a prompt. If the script lacks something, change it here and extend `scripts/skydocked-test-build.test.mjs`.

See [Try a build without installing it](docs/install.md#try-a-build-without-installing-it) for the steps.

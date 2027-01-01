# Instructions for agents

## Launch a preview build

Use `scripts/skydocked-test-build.sh` to run an Arch package from the **Package** workflow. The `skydocked-arch` artifact contains the same script. For a build without it, take the script from `main`.

Do not write your own launcher, and do not paste a copy of the script into a prompt. If the script lacks something, change it here and extend `scripts/skydocked-test-build.test.mjs`.

See [Try a build without installing it](docs/install.md#try-a-build-without-installing-it) for the steps.

## Use the name Skydocked

The app was called Orbit. `npm run lint:name` fails on a new use of the old name in a file or a file name. Rename it to Skydocked.

Some old names must stay, because saved files, links, installed apps and deployed services use them. `scripts/old-name.json` lists them with a reason. Add a rule there only when a rename would break something for a user. Delete a rule when its last use is gone.

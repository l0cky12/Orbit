# Instructions for agents

## Deploy to the computer and Home

When asked to deploy or redeploy, run `scripts/deploy.sh`. It updates the desktop app and the Skydocked Home server to the last commit. Do not update only one of them: apps such as Tailscale run on Home, so a fix in the desktop app alone does not reach them.

See [Deploy your own changes](docs/install.md#deploy-your-own-changes) for the settings and how to go back.

## Launch a preview build

Use `scripts/skydocked-test-build.sh` to run an Arch package from the **Package** workflow. The `skydocked-arch` artifact contains the same script. For a build without it, take the script from `main`.

Do not write your own launcher, and do not paste a copy of the script into a prompt. If the script lacks something, change it here and extend `scripts/skydocked-test-build.test.mjs`.

See [Try a build without installing it](docs/install.md#try-a-build-without-installing-it) for the steps.

## Use the name Skydocked

The app was called Orbit. `npm run lint:name` fails on a new use of the old name in a file or a file name. Rename it to Skydocked.

Some old names must stay, because saved files, links, installed apps and deployed services use them. `scripts/old-name.json` lists them with a reason. Add a rule there only when a rename would break something for a user. Delete a rule when its last use is gone.

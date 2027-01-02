# Visual screenshot checker

This checker captures the current Skydocked React app and compares each scene with an approved baseline in `design/baselines/`.

It does not read Grok Bot reference captures, and it does not need a `grok-bot-clone` checkout.

The frozen pre-redesign pictures live in `design/before/`. Those files stay as the "before" record. The checker uses `design/baselines/`, which starts as a copy of that record.

## Check the current app

```sh
npm --prefix app run build
tools/visual/run.sh
```

Compare one scene:

```sh
tools/visual/run.sh chat-dark
```

A scene fails when more than 0.05% of its pixels differ from the approved baseline. Diffs land in `verification/`, which Git ignores.

The capture uses the offline demo (`?demo&freeze`) in a headless Chromium. It needs no provider key and no `AGENTD_HOME`.

## Approve new baselines after a redesign step

When a screen looks right and you want the checker to treat that look as the new standard:

```sh
npm --prefix app run build
tools/visual/approve.sh
```

That command recaptures every scene and copies the pictures into `design/baselines/`. It leaves `design/before/` unchanged.

To approve one scene after capturing it:

```sh
node tools/visual/capture.mjs chat-dark
cp verification/screenshots/chat-dark.png design/baselines/chat-dark.png
```

Set `SKYDOCKED_BASELINES` to compare against another folder.

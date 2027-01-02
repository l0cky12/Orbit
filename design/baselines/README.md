# Approved visual baselines

The screenshot checker compares the current app with the PNG files in this folder.

These files started as copies of `design/before/`. After a redesign step that you want to keep, approve new baselines with:

```sh
npm --prefix app run build
tools/visual/approve.sh
```

That command does not change `design/before/`.

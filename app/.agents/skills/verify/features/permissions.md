# Manage permissions

Run `app/.agents/skills/verify/run permissions` on Node 24. Open Settings with
Control+, and select Permissions. The demo uses synthetic settings and
keeps changes in the current tab across reloads. Connected apps, including
Tailscale, reset on reload.

- Change review mode. Check that only Auto-review shows the reviewer model.
- Add, cancel, edit and delete rules. Reload and check that saved rules persist.
- Clear an old block under Never allow. Check that the other rules remain. A fresh
  demo has no old blocks. The spec seeds them in `sessionStorage` and reloads.
- Export approval history and check the downloaded JSON.
- Open Skydocked Cloud and toggle the simulated route. Reject private-key input, then add,
  inspect and remove the test CA.
- Connect a simulated Tailscale account in Marketplace and confirm that its
  Network row appears in Skydocked Cloud. Check the inline rule editor at mobile width.

The trace and dialog screenshots show the browser UI. Use a disposable
desktop or cloud profile to test daemon persistence, connector execution,
routing on disconnect and certificate trust.

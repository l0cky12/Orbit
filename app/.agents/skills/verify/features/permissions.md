# Manage permissions

Run `app/.agents/skills/verify/run permissions` on Node 24. Open Settings with
Control+, and select Permissions. The demo uses synthetic settings and
keeps changes in the current tab across reloads.

- Change review mode and this computer's policy. Add, cancel, edit and
  delete exceptions. Reload and check that saved rules persist.
- Open apps, select Calendar, and expand Writes. Check the group counts
  and change a group and tool policy. Reset the tool to Auto-review.
- Export approval history and check the downloaded JSON.
- Toggle the simulated cloud route. Reject private-key input, then add,
  inspect and remove the test CA.
- Connect a simulated Tailscale account in Marketplace and confirm that its
  Network row appears. Check the inline rule editor at mobile width.

The trace and dialog screenshots show the browser UI. Use a disposable
desktop or cloud profile to test daemon persistence, connector execution,
routing on disconnect and certificate trust.

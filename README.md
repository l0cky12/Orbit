# Skydocked Home verification

These are browser recordings of the built app using disposable data. The desktop IPC bridge is simulated in all three recordings. No paid model, live cloud, hypervisor or packaged desktop was used.

- [Private Home and Settings](home-simulated.webm) uses a real authenticated gateway and daemon. The Docker engine and the fixed GitHub key verification response are simulated. The test checks container state, removal, authorization, refusal and Vault persistence on daemon restart. Opening an unrelated Settings tab only demonstrates navigation.
- [Provider accounts](providers-simulated.webm) uses simulated provider authentication and model replies. See the named accounts and restart images.
- [Custom agent](pi-acp.webm) runs the real Pi ACP executable on Linux with a simulated model server. It reconnects after a daemon restart.

| Before | After |
|---|---|
| [Boxes](before-boxes.png) | [Running on simulated Docker](running.png) |
| [Vault](before-vault.png) | [Locked](locked.png), [denied](denied.png), [authorized](authorized.png), [reopened](persisted.png) |
| [Permissions](before-permissions.png) | [Read-only private Home](permissions.png) |

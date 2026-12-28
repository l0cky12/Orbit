# State and service boundaries

- F02 keeps a bounded list of IDs in process. The existing open action loads the conversation. Closing the window clears the trail. Only the final switch invokes that action.
- F03 writes to the active composer. It reads a range inside the transcript, never the system clipboard. The existing form owns submission, pending attachments and provider checks. Room text stays in the room component.
- F04 adds two optional finite values to the existing preference parser. The UI clamps both at display time. Older saved documents require no migration. Pointer movement changes CSS locally. Release commits one preference update.
- F05 calls the existing room dialog and client. It uses the same title, membership and daemon checks as the sidebar. The sample browser cannot create rooms. No new credentials, accounts, uploads, payment services, REST handlers or database tables.
- F06 adds zoom, fullscreen query and fullscreen setter permissions to the main window. No changes to Quick Chat or Point and Chat permissions. Spellcheck remains browser and dictionary dependent.

No change to rate limits, identity, backups or session authorization. This is not a service security audit.

import type { GoogleService } from "../../../core/google/types";
import { UninstallApp } from "../UninstallApp";
import { uninstallGoogle } from "./state";

export function GoogleUninstall({ service: { id, label } }: { service: GoogleService }) {
  return (
    <UninstallApp label={label} submit={() => uninstallGoogle(id)}
      note="Saved chats and data already sent to AI providers stay where they are. Later messages in those chats can still include old Google data.">
      Skydocked removes every {label} account on this computer. All Bots and AI providers here lose access to its tools. Other Google apps and other computers keep their connections.
    </UninstallApp>
  );
}

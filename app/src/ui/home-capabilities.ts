import { useEffect, useState } from "react";
import { shell } from "../native/bridge";
import { mode } from "./session";

type Access =
  | { kind: "local" }
  | { kind: "loading" }
  | { kind: "unavailable"; message: string }
  | { kind: "home"; deployment: "private" | "managed"; boxes: boolean; byoBoxes: boolean; vault: boolean; editPermissions: boolean };

export function useHomeCapabilities(): Access {
  const [access, setAccess] = useState<Access>(mode.kind === "home" ? { kind: "loading" } : { kind: "local" });
  useEffect(() => {
    if (mode.kind !== "home") return;
    let active = true;
    void shell.homeCapabilities().then((reply) => {
      if (!active) return;
      if (!reply || (reply.deployment !== "private" && reply.deployment !== "managed")) throw new Error();
      setAccess({ kind: "home", deployment: reply.deployment, boxes: reply.boxes === true, byoBoxes: reply.byoBoxes === true,
        vault: reply.vault === true, editPermissions: reply.editPermissions === true });
    }).catch(() => {
      if (active) setAccess({ kind: "unavailable", message: "Could not check Home support. Check your connection and reopen Settings, or update the Home server." });
    });
    return () => { active = false; };
  }, []);
  return access;
}

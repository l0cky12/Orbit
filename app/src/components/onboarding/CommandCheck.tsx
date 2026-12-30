import { useEffect, useState } from "react";
import { isWindows, shell } from "../../native/bridge";
import { copyText } from "../../ui/actions";
import { checkCommands, type Commands } from "./setup";

const SUMMARIES: Readonly<Record<Commands["state"], string>> = {
  checking: "Checking whether Bots can run commands",
  works: "Bots can run commands on this computer",
  unknown: "Skydocked couldn't check whether Bots can run commands",
  missing: "Bots can't run commands yet. Chat works without them.",
  refused: "Bots can't run commands yet. Chat works without them.",
  failed: "Bots can't run commands yet. Chat works without them.",
};

const INSTALLERS: readonly (readonly [RegExp, string])[] = [
  [/ubuntu|debian|mint|pop!_os/i, "sudo apt install bubblewrap"],
  [/arch|manjaro|endeavouros|cachyos/i, "sudo pacman -S bubblewrap"],
  [/fedora/i, "sudo dnf install bubblewrap"],
];

const RESTART = "Then choose Quit Skydocked in the tray menu, and open Skydocked again.";

function Fix({ commands, onRetry }: { commands: Commands; onRetry: () => void }) {
  switch (commands.state) {
    case "checking":
    case "works":
      return (
        <p>
          {isWindows()
            ? "Commands run in a sandbox that is part of Windows. They can change files in the workspace folder and nowhere else."
            : "Commands run in a sandbox called bubblewrap. They can change files in the workspace folder and nowhere else."}
        </p>
      );
    case "unknown":
      return (
        <>
          <p>Chat works without them. Reported reason: {commands.reason}</p>
          <button className="link-button" data-action="check-commands" onClick={onRetry}>Check commands again</button>
        </>
      );
    case "missing": {
      const command = INSTALLERS.find(([name]) => name.test(commands.system ?? ""))?.[1];
      if (!command) return <p>Bots run commands only in a sandbox called bubblewrap, and it is not installed. Install the package <code>bubblewrap</code> with the package manager of your system. {RESTART}</p>;
      return (
        <>
          <p>Bots run commands only in a sandbox called bubblewrap, and it is not installed. Run this command in a terminal. {RESTART}</p>
          <code className="onboarding-command">{command}</code>
          <button className="link-button" onClick={() => void copyText(command, "Copied command")}>Copy command</button>
        </>
      );
    }
    case "refused":
      return (
        <p>
          The sandbox, bubblewrap, is installed, but your system does not let it start. An administrator of this computer can allow it.
          {/ubuntu/i.test(commands.system ?? "") && <> On Ubuntu, that takes an AppArmor profile for <code>bwrap</code>. The Skydocked troubleshooting guide has the steps under “Bots cannot run commands on Ubuntu”.</>}
        </p>
      );
    case "failed":
      return (
        <p>
          {isWindows()
            ? "The sandbox that runs commands did not start. Install Skydocked again to repair it."
            : <>The sandbox that runs commands, bubblewrap, did not start. {RESTART.replace("Then choose", "Choose")} If that does not help, run <code>agentctl doctor</code> in a terminal.</>}
        </p>
      );
  }
}

/** Commands are optional, so a problem here never stands in the way of the chat. */
export function CommandCheck() {
  const [commands, setCommands] = useState<Commands>({ state: "checking" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let isShown = true;
    void checkCommands(shell).then((found) => {
      if (isShown) setCommands(found);
    });
    return () => {
      isShown = false;
    };
  }, [attempt]);
  const reason = "reason" in commands && commands.state !== "unknown" ? commands.reason : null;
  return (
    <details className="onboarding-more" data-check="commands" data-state={commands.state}>
      <summary>{SUMMARIES[commands.state]}</summary>
      <Fix commands={commands} onRetry={() => setAttempt(attempt + 1)} />
      {reason && <p>Reported reason: <code>{reason}</code></p>}
    </details>
  );
}

import { installedGuide, type Change } from "../../native/guide";
import build from "../../native/preview-guide.json";
import { copyText, focusComposer, writeMessage } from "../../ui/actions";
import { closeDialog, toast } from "../../ui/overlay-state";
import { currentBot, uiStorage, view } from "../../ui/session";

export const guide = installedGuide(build, uiStorage);

function putInChat(prompt: string) {
  const bot = currentBot();
  if (!bot || view.get().drafts[bot.id] || view.get().recording || view.get().voiceChat) {
    toast("Open an empty chat draft first, or copy the prompt");
    return;
  }
  writeMessage(bot.id, prompt);
  closeDialog();
  requestAnimationFrame(focusComposer);
}

function Entry({ change }: { change: Change }) {
  return (
    <article>
      <strong>{change.title}</strong>
      {change.steps.length > 0 && <ol>{change.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>}
      {change.prompt && <>
        <pre>{change.prompt}</pre>
        <button className="pill is-quiet" onClick={() => void copyText(change.prompt, "Copied prompt")}>Copy prompt</button>
        <button className="pill is-quiet" onClick={() => putInChat(change.prompt)}>Use prompt</button>
      </>}
      {change.expected && <p><b>Expected result</b> {change.expected}</p>}
    </article>
  );
}

export function UpdateGuide() {
  if (!build.revision) return null;
  const entries = guide.changes.map((change) => <Entry key={change.sha} change={change} />);
  return (
    <div className="update-notes update-guide">
      <b>{guide.complete ? "What changed since your last update" : "Recent changes"}</b>
      {!guide.complete && <p>We couldn’t match your previous version. Showing the latest changes instead.</p>}
      {!entries.length && <p>No user-facing changes were listed.</p>}
      {entries.slice(0, 3)}
      {entries.length > 3 && <details><summary>Show {entries.length - 3} more changes</summary>{entries.slice(3)}</details>}
    </div>
  );
}

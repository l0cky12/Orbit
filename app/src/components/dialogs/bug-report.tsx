import { useEffect, useState } from "react";
import { describeDetails, hasHiddenCharacters, looksPrivate, reportHead, type BugReport, type IssueState, type ReportDetails, type Submission } from "../../core/bug-report";
import { list, number } from "../../lib/parse";
import { openDocument } from "../../lib/storage";
import { createStore, useStore } from "../../lib/store";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { copyText, saveFile } from "../../ui/actions";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { savedToDisk, uiStorage } from "../../ui/session";
import { Switch } from "../Switch";
import { publicDetails, readDiagnostics } from "./computer-status";

const repository = "https://github.com/l0cky12/Skydocked";
const historyKey = "bug-reports";
const history = openDocument({ storage: uiStorage, key: historyKey, version: 1, parse: list(number), onTrouble() {} });
const validIssue = (id: number) => Number.isSafeInteger(id) && id > 0;

type Attempt =
  | { status: "sending"; report: BugReport }
  | { status: "sent"; number: number; saved: boolean }
  | { status: "failed"; report: BugReport; reason: Exclude<Submission["status"], "sent"> };

const reports = createStore<{ attempt: Attempt | null; numbers: readonly number[] }>({
  attempt: null,
  numbers: isNative ? history.read()?.filter(validIssue) ?? [] : [],
});

const problems = {
  hidden: "Remove hidden control or direction marks. Try typing the description instead of pasting it.",
  invalid: "Check your description and try again.",
  sensitive: "Remove passwords, keys and other private details before posting.",
  throttled: "Too many reports. Please wait a few minutes and try again.",
  uncertain: "GitHub may have received this report. Try again in a minute with the same text or search for it before starting a new one.",
  unavailable: "Reporting is temporarily unavailable. Try again later.",
  offline: "Skydocked could not reach the reporting service. Check your connection and try again.",
};

async function submit(report: BugReport) {
  if (reports.get().attempt?.status === "sending") return;
  reports.set({ attempt: { status: "sending", report } });
  const result = await shell.submitBugReport(report).catch(() => ({ status: "offline" }) as const);
  if (result.status !== "sent") {
    reports.set({ attempt: { status: "failed", report, reason: result.status } });
    return;
  }
  const numbers = [result.number, ...reports.get().numbers.filter((id) => id !== result.number)].slice(0, 20);
  const saved = history.write(numbers) && await savedToDisk(historyKey);
  reports.set({ numbers, attempt: { status: "sent", number: result.number, saved } });
}

function IssueLink({ id }: { id: number }) {
  return <a href={`${repository}/issues/${id}`} target="_blank" rel="noreferrer">Issue #{id}</a>;
}

function Receipt({ id }: { id: number }) {
  const [state, setState] = useState<IssueState | "checking" | null>(null);
  const check = async () => {
    setState("checking");
    setState(await shell.bugReportStatus(id).catch(() => "unknown" as const));
  };
  return (
    <li>
      <IssueLink id={id} />
      <span role="status">{state && { checking: "Checking…", unknown: "Unavailable", open: "Open", closed: "Closed" }[state]}</span>
      <button className="pill" disabled={state === "checking"} onClick={check}>Check status</button>
    </li>
  );
}

function ReportHistory() {
  const numbers = useStore(reports, (state) => state.numbers);
  return (
    <div className="report-content">
      <p>Latest reports on this device. Checking a status contacts GitHub.</p>
      <ul>{numbers.map((id) => <Receipt key={id} id={id} />)}</ul>
    </div>
  );
}

/** The file stays on this computer until the user does something with it. */
function SavedReport({ text, description }: { text: string | null; description: string }) {
  const save = () => {
    if (text === null) return;
    const name = `skydocked-report-${new Date().toLocaleDateString("en-CA")}.txt`;
    saveFile({ name, type: "text/plain", text: reportHead(description) + text });
  };
  return (
    <fieldset className="report-file">
      <div>
        <span>Save a report on this computer</span>
        <button className="pill is-solid" type="button" data-action="save-report" disabled={text === null} onClick={save}>Save report</button>
      </div>
      <p>One file with your description, facts about this computer and the recent log. Messages, names and files are left out of the log. Nothing is sent.</p>
      {text === null ? <p role="status">Reading the log…</p> : (
        <details>
          <summary>Read it first</summary>
          {/* The log can be long, so it is a block of its own that typing leaves alone. */}
          <div className="report-text" tabIndex={0} role="region" aria-label="What the report contains">
            <pre>{reportHead(description)}</pre>
            <pre>{text}</pre>
          </div>
        </details>
      )}
    </fieldset>
  );
}

function ReportForm() {
  const attempt = useStore(reports, (state) => state.attempt);
  const previous = attempt && attempt.status !== "sent" ? attempt.report : null;
  const [text, setText] = useState(previous?.description ?? "");
  const [include, setInclude] = useState(!previous || !!previous.diagnostics);
  const [details, setDetails] = useState<ReportDetails | null>(previous?.diagnostics ?? null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [log, setLog] = useState<string | null>(null);

  useEffect(() => {
    if (!isNative) {
      setEnabled(false);
      setDetails({});
      return;
    }
    void shell.problemReport().then(setLog, (error: unknown) => setLog(`The log could not be read: ${troubleOf(error)}\n`));
    void shell.bugReportingEnabled().then(setEnabled, () => setEnabled(false));
    if (details !== null || attempt?.status === "sent") return;
    void Promise.all([shell.installedVersion().catch(() => ""), readDiagnostics(shell.collectDiagnostics)])
      .then(([version, diagnostics]) => setDetails(publicDetails(version, diagnostics)));
  }, []);

  if (attempt?.status === "sent") {
    return (
      <div className="report-content">
        <p role="status">Skydocked opened <IssueLink id={attempt.number} /> on GitHub.</p>
        <p>{attempt.saved ? "Check its status in About Skydocked under My reports." : "Save this link. Skydocked could not save it on this device."}</p>
        <div className="dialog-actions"><button className="pill is-solid" onClick={closeDialog}>Done</button></div>
      </div>
    );
  }

  const description = text.trim();
  const preview = details && describeDetails(details);
  const diagnostics = include && preview && details ? details : undefined;
  const sending = attempt?.status === "sending";
  const retry = previous && description === previous.description && diagnostics === previous.diagnostics;
  const problem = hasHiddenCharacters(description) ? "hidden" : looksPrivate(description) ? "sensitive"
    : retry && attempt?.status === "failed" ? attempt.reason : null;
  const blocked = !description || sending || problem === "sensitive" || problem === "hidden";
  const send = () => {
    if (!enabled || blocked) return;
    if (!details) setInclude(false);
    void submit(retry ? previous : { id: crypto.randomUUID(), description, ...(diagnostics && { diagnostics }) });
  };
  return (
    <form className="report-content" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <label className="field">
        <span>What went wrong?</span>
        <textarea autoFocus rows={5} maxLength={4000} disabled={sending} value={text} name="description"
          placeholder="What did you do, and what happened instead?" onChange={(event) => setText(event.target.value)} />
      </label>
      {isNative && <SavedReport text={log} description={description} />}
      <h3>Post on GitHub instead</h3>
      <p>Anyone can read this issue on GitHub, and it never includes the log. Leave out private information.{" "}
        <a href={`${repository}/security/policy`} target="_blank" rel="noreferrer">Report security problems privately</a>
      </p>
      {preview && (
        <fieldset disabled={sending}>
          <div>Include diagnostics <Switch type="button" label="Include diagnostics" on={include} onToggle={() => setInclude(!include)} /></div>
          {include && <p>{preview}</p>}
        </fieldset>
      )}
      {isNative && details === null && <p role="status">Checking this device. You can post now without diagnostics.</p>}
      {isNative && details && !preview && <p>Diagnostics are unavailable. You can still report the problem.</p>}
      {problem && <p role="alert">{problems[problem]}{" "}
        {problem === "uncertain" && previous && <a href={`${repository}/issues?q=is%3Aissue+in%3Abody+${previous.id}`} target="_blank" rel="noreferrer">Find this report</a>}
      </p>}
      {enabled === false ? (
        <>
          <p>This build cannot post directly. Copy your report and paste it on GitHub. GitHub requires sign-in.</p>
          <div className="dialog-actions">
            <button className="pill" type="button" disabled={blocked}
              onClick={() => copyText(diagnostics ? `${description}\n\n${preview}` : description, "Copied report")}>Copy report</button>
            <a className="pill is-solid" href={`${repository}/issues/new`} target="_blank" rel="noreferrer">Open GitHub</a>
          </div>
        </>
      ) : (
        <div className="dialog-actions">
          <button type="button" className="pill" disabled={sending} onClick={() => {
            reports.set({ attempt: null });
            closeDialog();
          }}>{attempt?.status === "failed" ? "Discard report" : "Cancel"}</button>
          <button type="submit" className="pill is-solid" disabled={!enabled || blocked}>
            {sending ? "Posting…" : "Post public issue"}
          </button>
        </div>
      )}
    </form>
  );
}

export const openReport = () => openDialog({
  className: "dialog-report",
  title: "Report a bug",
  body: <ReportForm />,
  onClose() {
    if (reports.get().attempt?.status === "sent") reports.set({ attempt: null });
  },
});

export function ReportActions() {
  const numbers = useStore(reports, (state) => state.numbers);
  return (
    <>
      <button className="pill is-solid" data-action="report-bug" onClick={openReport}>Report a bug</button>
      {numbers.length > 0 && (
        <button className="pill" data-action="my-reports"
          onClick={() => openDialog({ className: "dialog-report", title: "My reports", body: <ReportHistory /> })}>My reports</button>
      )}
    </>
  );
}

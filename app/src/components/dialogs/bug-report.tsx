import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { describeDetails, hasHiddenCharacters, isEmail, looksPrivate, reportText, trimLog, type BugReport, type Progress, type ReportDetails, type Submission } from "../../core/bug-report";
import { list, number, object, text as string } from "../../lib/parse";
import { openDocument } from "../../lib/storage";
import { createStore, useStore } from "../../lib/store";
import { isNative, shell } from "../../native/bridge";
import { copyText, saveFile } from "../../ui/actions";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { savedToDisk, uiStorage } from "../../ui/session";
import { Switch } from "../Switch";
import { readDiagnostics, serviceDetails } from "./computer-status";

/** The random id proves to the reporting service that this device sent the report. */
interface Receipt {
  readonly id: string;
  readonly number: number;
}

const newIssue = "https://github.com/l0cky12/Skydocked/issues/new";
const reportSecurity = "https://github.com/l0cky12/Skydocked-site/security/advisories/new";
const historyKey = "problem-reports";
const history = openDocument({ storage: uiStorage, key: historyKey, version: 1, parse: list(object<Receipt>({ id: string, number }, {})), onTrouble() {} });

type Attempt =
  | { status: "sending"; report: BugReport }
  | { status: "sent"; number: number; saved: boolean }
  | { status: "failed"; report: BugReport; reason: Exclude<Submission["status"], "sent"> };

const reports = createStore<{ attempt: Attempt | null; receipts: readonly Receipt[] }>({
  attempt: null,
  receipts: isNative ? history.read() ?? [] : [],
});

const problems = {
  invalid: "Skydocked could not send this report. Change the description and try again.",
  sensitive: "Remove passwords, keys and other private details.",
  throttled: "Too many reports were sent. Wait a few minutes, then try again.",
  uncertain: "Your report may have arrived. Wait a minute, then try again. Skydocked won’t send it twice.",
  unavailable: "Reports can’t be received right now. Try again later.",
  offline: "Skydocked could not reach the reporting service. Check your connection and try again.",
};
const hidden = "Remove hidden characters. Try typing the text instead of pasting it.";

async function submit(report: BugReport) {
  if (reports.get().attempt?.status === "sending") return;
  reports.set({ attempt: { status: "sending", report } });
  const result = await shell.submitBugReport(report).catch(() => ({ status: "offline" }) as const);
  if (result.status !== "sent") {
    reports.set({ attempt: { status: "failed", report, reason: result.status } });
    return;
  }
  const receipts = [{ id: report.id, number: result.number }, ...reports.get().receipts.filter(({ id }) => id !== report.id)].slice(0, 20);
  const saved = history.write(receipts) && await savedToDisk(historyKey);
  reports.set({ receipts, attempt: { status: "sent", number: result.number, saved } });
}

const progressWords: Record<Progress | "checking", string> = {
  checking: "Checking…",
  received: "Received",
  accepted: "Accepted",
  fixed: "Fixed",
  closed: "Closed",
  unknown: "Status unavailable",
};

function ReceiptRow({ id, number }: Receipt) {
  const [state, setState] = useState<Progress | "checking" | null>(null);
  const check = async () => {
    setState("checking");
    setState(await shell.bugReportStatus(id).catch(() => "unknown" as const));
  };
  return (
    <li>
      <span>Report {number}</span>
      <span role="status">{state && progressWords[state]}</span>
      <button className="pill" disabled={state === "checking"} aria-label={`Check status of report ${number}`} onClick={check}>Check status</button>
    </li>
  );
}

function ReportHistory() {
  const receipts = useStore(reports, (state) => state.receipts);
  return (
    <div className="report-content">
      <p>The latest reports from this device.</p>
      <ul>{receipts.map((receipt) => <ReceiptRow key={receipt.id} {...receipt} />)}</ul>
    </div>
  );
}

/** What the app adds to a report. Each part arrives on its own, because a hung agentd takes longer than a person who types. */
function useFacts(frozen: BugReport | null) {
  const [details, setDetails] = useState<ReportDetails>(frozen?.diagnostics ?? {});
  const [log, setLog] = useState<string | null | undefined>(frozen ? frozen.log ?? null : undefined);
  useEffect(() => {
    if (!isNative || frozen) {
      if (!isNative) setLog(null);
      return;
    }
    const add = (more: ReportDetails) => setDetails((known) => ({ ...known, ...more }));
    void shell.problemReport().then((text) => setLog(trimLog(text)), () => setLog(null));
    void shell.reportFacts().then(add, () => {});
    void readDiagnostics(shell.collectDiagnostics).then((diagnostics) => add(serviceDetails(diagnostics)));
    void shell.checkSandbox().then((works) => add({ sandbox: works ? "works" : "fails" }), () => {});
  }, []);
  return { details, log };
}

interface Answers {
  readonly description: string;
  readonly steps: string;
  readonly email: string;
  readonly withLog: boolean;
}

type Field = Exclude<keyof Answers, "withLog">;

const answersOf = (report: BugReport): Answers =>
  ({ description: report.description, steps: report.steps ?? "", email: report.email ?? "", withLog: report.log !== undefined });

function findProblem({ description, steps, email }: Answers): { field: Field; message: string } | null {
  if (!description) return { field: "description", message: "Describe what went wrong." };
  for (const [field, words] of [["description", description], ["steps", steps]] as const) {
    if (hasHiddenCharacters(words)) return { field, message: hidden };
    if (looksPrivate(words)) return { field, message: problems.sensitive };
  }
  return email && !isEmail(email) ? { field: "email", message: "Enter an email address such as name@example.com, or leave this empty." } : null;
}

function ReportForm() {
  const attempt = useStore(reports, (state) => state.attempt);
  const [previous, setPrevious] = useState(attempt && attempt.status !== "sent" ? attempt.report : null);
  const [draft, setDraft] = useState<Answers>(previous ? answersOf(previous) : { description: "", steps: "", email: "", withLog: true });
  const [checked, setChecked] = useState(false);
  const [showsMore, setShowsMore] = useState(Boolean(draft.steps || draft.email));
  const [enabled, setEnabled] = useState<boolean | null>(isNative ? null : false);
  const { details, log } = useFacts(previous);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();

  useEffect(() => {
    if (isNative) void shell.bugReportingEnabled().then(setEnabled, () => setEnabled(false));
  }, []);

  if (attempt?.status === "sent") {
    return (
      <div className="report-content">
        <p role="status">Report {attempt.number} was received. Thank you.</p>
        <p>{attempt.saved ? "To see how far it is, open About Skydocked, My reports." : "Skydocked could not save this number on this device, so write it down."}</p>
        <div className="dialog-actions"><button className="pill is-solid" autoFocus onClick={closeDialog}>Done</button></div>
      </div>
    );
  }

  const answers: Answers = { ...draft, description: draft.description.trim(), steps: draft.steps.trim(), email: draft.email.trim() };
  const build = (): BugReport => ({
    id: crypto.randomUUID(),
    description: answers.description,
    ...(answers.steps && { steps: answers.steps }),
    ...(answers.email && { email: answers.email }),
    ...(answers.withLog && log && { log }),
    diagnostics: details,
  });
  /* The same answers send the same report again, with the log and the facts of the first attempt, so that the service can tell it is a retry. */
  const same = previous && Object.entries(answersOf(previous)).every(([name, value]) => answers[name as keyof Answers] === value) ? previous : null;
  const shown = same ?? build();
  const sending = attempt?.status === "sending";
  const waitsForLog = log === undefined && answers.withLog;
  const problem = findProblem(answers);
  /* A secret is named at once. An empty field is named when the user wants to send. */
  const visible = problem && (checked || (problem.field !== "email" && answers.description)) ? problem : null;
  const failure = !visible && same && attempt?.status === "failed" ? problems[attempt.reason] : null;
  const change = (change: Partial<Answers>) => setDraft((known) => ({ ...known, ...change }));

  const isReady = (): boolean => {
    setChecked(true);
    if (!problem) return true;
    if (problem.field !== "description") setShowsMore(true);
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(`[name="${problem.field}"]`)?.focus());
    return false;
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!enabled || sending || waitsForLog || !isReady()) return;
    setPrevious(shown);
    /* The log can be missing although the switch is on. The answers then have to match what was sent, or a retry gets a new id. */
    setDraft(answersOf(shown));
    void submit(shown);
  };
  const save = () => {
    if (!isReady()) return;
    const name = `skydocked-report-${new Date().toLocaleDateString("en-CA")}.txt`;
    saveFile({ name, type: "text/plain", text: reportText(shown) });
  };
  const invalid = (field: Field) => visible?.field === field && { "aria-invalid": true, "aria-describedby": `${id}-problem` };
  const problemOf = (field: Field) => visible?.field === field && <p id={`${id}-problem`} role="alert">{visible.message}</p>;
  const saveButton = <button className="pill" type="button" data-action="save-report" disabled={waitsForLog} onClick={save}>Save report</button>;

  return (
    <form className="report-content" ref={form} noValidate onSubmit={send}>
      <label className="field">
        <span>What went wrong?</span>
        <textarea autoFocus rows={5} maxLength={4000} disabled={sending} value={draft.description} name="description" {...invalid("description")}
          placeholder="I clicked Connect in Apps and the window went blank." onChange={(event) => change({ description: event.target.value })} />
      </label>
      {problemOf("description")}
      <p>
        {enabled === false ? "This version can’t send reports itself. Save the report, or post it on GitHub, where anyone can read it." : "Only the Skydocked team can read this."}{" "}
        Leave out passwords.{" "}
        <a href={reportSecurity} target="_blank" rel="noreferrer">Report a security problem</a>
      </p>
      {isNative && (
        <>
          <div className="report-row">
            <span>Include the recent log</span>
            <Switch type="button" label="Include the recent log" on={draft.withLog} disabled={sending} onToggle={() => change({ withLog: !draft.withLog })} />
          </div>
          <p className="report-note">
            Helps find the cause. Messages, names and keys are left out.{enabled !== false && " Deleted after 90 days."}
          </p>
          {waitsForLog && <p className="report-note" role="status">Reading the log…</p>}
          {log === null && draft.withLog && <p className="report-note" role="status">The log could not be read. You can still report the problem.</p>}
        </>
      )}
      <details open={showsMore} onToggle={(event) => setShowsMore(event.currentTarget.open)}>
        <summary>{enabled === false ? "Add steps" : "Add steps or an email for a reply"}</summary>
        <label className="field">
          <span>Steps to make it happen again (optional)</span>
          <textarea rows={3} maxLength={4000} disabled={sending} value={draft.steps} name="steps" {...invalid("steps")}
            onChange={(event) => change({ steps: event.target.value })} />
        </label>
        {problemOf("steps")}
        {enabled !== false && (
          <>
            <label className="field">
              <span>Email for a reply (optional)</span>
              <input type="email" autoComplete="email" maxLength={254} disabled={sending} value={draft.email} name="email" {...invalid("email")}
                placeholder="name@example.com" onChange={(event) => change({ email: event.target.value })} />
            </label>
            {problemOf("email")}
            <p className="report-note">Used only to answer this report. Deleted after 90 days.</p>
          </>
        )}
      </details>
      <details className="report-preview">
        <summary>{enabled === false ? "See what is saved" : "See what is sent"}</summary>
        <div className="report-text" tabIndex={0} role="region" aria-label="What the report contains"><pre>{reportText(shown)}</pre></div>
      </details>
      {failure && <p role="alert">{failure}</p>}
      {enabled === false ? (
        <div className="dialog-actions">
          {isNative && saveButton}
          <button className="pill" type="button"
            onClick={() => isReady() && copyText([answers.description, answers.steps, describeDetails(details).join("\n")].filter(Boolean).join("\n\n"), "Copied report without the log")}>Copy report</button>
          <a className="pill is-solid" href={newIssue} target="_blank" rel="noreferrer">Open GitHub</a>
        </div>
      ) : (
        <div className="dialog-actions">
          {failure && saveButton}
          <button type="button" className="pill" disabled={sending} onClick={() => {
            reports.set({ attempt: null });
            closeDialog();
          }}>{attempt?.status === "failed" ? "Discard report" : "Cancel"}</button>
          <button type="submit" className="pill is-solid" disabled={!enabled || sending || waitsForLog}>{sending ? "Sending…" : "Send report"}</button>
        </div>
      )}
    </form>
  );
}

export const openReport = () => openDialog({
  className: "dialog-report",
  title: "Report a problem",
  body: <ReportForm />,
  onClose() {
    if (reports.get().attempt?.status === "sent") reports.set({ attempt: null });
  },
});

export function ReportActions() {
  const receipts = useStore(reports, (state) => state.receipts);
  return (
    <>
      <button className="pill is-solid" data-action="report-bug" onClick={openReport}>Report a problem</button>
      {receipts.length > 0 && (
        <button className="pill" data-action="my-reports"
          onClick={() => openDialog({ className: "dialog-report", title: "My reports", body: <ReportHistory /> })}>My reports</button>
      )}
    </>
  );
}

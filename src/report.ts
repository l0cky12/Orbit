import { collectDiagnostics, createHomeRedactor, readJournalLine, type DiagnosticsReport, type LogEntry } from './diagnostics.js';
import { defaultHome } from './config.js';
import { logFolder, readJournal } from './journal.js';

/** Enough for about 10,000 lines, and small enough to read before sharing. */
const REPORT_BYTES = 2_097_152;

const quoted = (value: unknown) => (typeof value === 'string' && /[\s"=]|^$/.test(value) ? JSON.stringify(value) : String(value));

export function formatEntry({ time, level, source, message, ...fields }: LogEntry): string {
  const details = Object.entries(fields).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${quoted(value)}`]));
  return [time, level, source === 'service' ? undefined : source, message, ...details].filter((part) => part !== undefined).join(' ');
}

const systemLines = ({ skydockedVersion, nodeVersion, os, bwrap, daemon }: DiagnosticsReport) => [
  `Node.js: ${nodeVersion}`,
  `System: ${os.name ?? os.platform}, kernel ${os.kernel}, ${os.arch}`,
  `Sandbox: ${bwrap.available ? (bwrap.version ?? 'available') : 'unavailable'}`,
  `agentd: ${skydockedVersion ?? 'unknown version'}, ${daemon.state}, config ${daemon.config}, provider ${daemon.provider ?? 'unknown'}`,
];

/** The text of a problem report. The desktop app puts the words of the user above it. */
export async function printReport(folder = logFolder(defaultHome())): Promise<string> {
  const report = await collectDiagnostics({ maxLogLines: 0 });
  const lines = readJournal(folder, REPORT_BYTES).flatMap((line) => {
    const entry = readJournalLine(line);
    return entry ? [formatEntry(entry)] : [];
  });
  const redact = createHomeRedactor(defaultHome());
  return redact(['System', ...systemLines(report), '', `Log, ${lines.length} lines, oldest first, times in UTC`, ...lines, ''].join('\n'));
}

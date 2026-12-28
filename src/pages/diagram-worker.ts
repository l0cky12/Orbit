import { parentPort, workerData } from 'node:worker_threads';
import { renderMermaidSVG } from 'beautiful-mermaid';

const { colors } = workerData as { colors: { bg: string; fg: string } };

/** The first drawing loads the layout engine, which must not count against the time of a diagram. */
renderMermaidSVG('graph TD\nA --> B', colors);
parentPort?.postMessage('ready');

/** The thread waits for batches, and the one that started it ends it. */
parentPort?.on('message', ({ job, sources }: { job: number; sources: string[] }) => {
  for (const source of sources) {
    try {
      parentPort?.postMessage({ job, drawn: { svg: renderMermaidSVG(source, { ...colors, font: 'Inter', transparent: true, padding: 16 }) } });
    } catch (error) {
      parentPort?.postMessage({ job, drawn: { problem: error instanceof Error ? error.message : String(error) } });
    }
  }
});

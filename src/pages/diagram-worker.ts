import { parentPort, workerData } from 'node:worker_threads';
import { renderMermaidSVG } from 'beautiful-mermaid';

const { sources, colors } = workerData as { sources: string[]; colors: { bg: string; fg: string } };

/** The first drawing loads the layout engine, which must not count against the time of a diagram. */
renderMermaidSVG('graph TD\nA --> B', colors);
parentPort?.postMessage('ready');

for (const source of sources) {
  try {
    parentPort?.postMessage({ svg: renderMermaidSVG(source, { ...colors, font: 'Inter', transparent: true, padding: 16 }) });
  } catch (error) {
    parentPort?.postMessage({ problem: error instanceof Error ? error.message : String(error) });
  }
}

import { parentPort, workerData } from 'node:worker_threads';
import { renderMermaidSVG } from 'beautiful-mermaid';

const { sources, colors } = workerData as { sources: string[]; colors: { bg: string; fg: string } };

parentPort?.postMessage(
  sources.map((source) => {
    try {
      return { svg: renderMermaidSVG(source, { ...colors, font: 'Inter', transparent: true, padding: 16 }) };
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  }),
);

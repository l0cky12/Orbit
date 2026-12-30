import { execFile } from 'node:child_process';
import { ownerEnv } from '../process.js';
import type { Logger } from '../logger.js';
import type { Caption } from './notes.js';
import type { LeaveResult, Screen } from './tab.js';

export type SpeechConfig = { program: string; model: string };
export type AudioChunk = { pcm?: string; listening?: boolean };

// 16 kHz mono, signed 16-bit little-endian. Pipe a bounded WAV to whisper.cpp.
// No microphone, desktop loopback, audio files or transcription service.
function wav(pcm: string) {
  if (pcm.length > 400_000) throw new Error('Oversized speech segment');
  const data = Buffer.from(pcm, 'base64');
  if (!data.length || data.length % 2) throw new Error('Invalid speech segment');
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export async function transcribeLocal({ program, model }: SpeechConfig, home: string, pcm: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const sound = wav(pcm);
  return new Promise<string>((resolve, reject) => {
    // With stdin as input recent whisper-cli needs an explicit output prefix
    // for console text. No file-output format is enabled.
    const job = execFile(program, ['-m', model, '-ng', '-nt', '-np', '-of', 'speech', '-f', '-'], {
      signal, timeout: 15_000, killSignal: 'SIGKILL', maxBuffer: 32_768,
      env: { PATH: '/usr/bin:/bin', ...ownerEnv(home, 'meet') },
    }, (error, stdout) => {
      if (error) return reject(error);
      const text = stdout.trim().replace(/\s+/g, ' ');
      resolve(/^\[.*?\]$/.test(text) ? '' : text);
    });
    job.stdin!.on('error', reject);
    job.stdin!.end(sound);
  });
}

/** Keep browser polling independent of recognition. A hold, consent change or
 * loss of admission cancels recognition and discards all undelivered words. */
export class LocalSpeech {
  readonly #recognize: (pcm: string, signal: AbortSignal) => Promise<string>;
  readonly #logger: Logger;
  #stop = new AbortController();
  #pending = Promise.resolve();
  #queued = 0;
  #lines: Caption[] = [];
  #id = 0;
  #failed = false;

  constructor(recognize: (pcm: string, signal: AbortSignal) => Promise<string>, logger: Logger) {
    this.#recognize = recognize;
    this.#logger = logger;
  }

  reset() {
    this.#stop.abort();
    this.#stop = new AbortController();
    this.#lines = [];
    this.#failed = false;
  }

  #push(pcm: string) {
    if (this.#failed) return;
    if (this.#queued >= 2) {
      this.#failed = true;
      this.#logger.error('Google Meet local speech fell behind');
      return;
    }
    this.#queued++;
    const { signal } = this.#stop;
    this.#pending = this.#pending.then(async () => {
      try {
        if (signal.aborted) return;
        const text = await this.#recognize(pcm, signal);
        // Meet uses positive row IDs. Never invent a speaker for mixed audio.
        if (text && !signal.aborted) this.#lines.push({ id: --this.#id, speaker: '', text });
      } catch {
        if (signal.aborted) return;
        this.#failed = true;
        this.#logger.error('Google Meet local speech unavailable');
      } finally {
        this.#queued--;
      }
    });
  }

  read(screen: Screen & AudioChunk): Screen {
    const { pcm, listening, ...view } = screen;
    if (view.state !== 'live' || view.enabled || !listening) {
      this.reset();
      return view;
    }
    if (pcm) this.#push(pcm);
    return { ...view, enabled: !this.#failed, localSpeech: this.#failed ? 'failed' : 'active',
      captions: view.captions.concat(this.#lines.splice(0)) };
  }

  async finish(final: LeaveResult & AudioChunk) {
    const { pcm, listening, ...view } = final;
    if (!listening) this.reset();
    else if (pcm) this.#push(pcm);
    await this.#pending;
    return { ...view, captions: view.captions.concat(this.#lines.splice(0)) };
  }
}

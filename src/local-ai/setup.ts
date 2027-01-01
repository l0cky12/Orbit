import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { errorMessage } from '../logger.js';
import { loopbackUrl } from '../voice/local-api.js';
import { cloudModel, hasRoom, isQuickEnough, localModels, secondsToFirstWord, type Trial } from './choose.js';
import { bestGpus, thisComputer, type Computer } from './computer.js';
import { downloadSize, Ollama, recommendedModels, type Account } from './ollama.js';
import { OllamaProgram, programSize, UNPACKED } from './program.js';

export const SetUpLocalAi = z.strictObject({ cloud: z.boolean().default(false) });

type Step = 'install' | 'start' | 'sign_in' | 'download' | 'try';
export type LocalAiRun = {
  /** `too_slow` means that no model here is quick enough for a Bot, and `unfit` that none used a tool as a Bot has to. */
  state: 'pending' | 'completed' | 'failed' | 'cancelled' | 'too_slow' | 'unfit';
  step: Step;
  model: string | null;
  received: number;
  total: number | null;
  signInUrl: string | null;
  error: string | null;
  /** What to choose once it is completed. */
  result: string | null;
  /** How long this computer needs to read the first message of a chat. */
  waitSeconds: number | null;
};
export type LocalAiView = {
  memory: number;
  gpu: { name: string; memory: number } | null;
  server: 'running' | 'stopped' | 'missing';
  /** Null while Ollama is signed out or does not run. */
  plan: string | null;
  /** The first model that Skydocked would try. Null when none fits. */
  model: string | null;
  /** The model that a setup ended with, while Ollama still has it. */
  ready: string | null;
  isSlow: boolean;
  /** Bytes. Null when a part of it is not known. */
  download: number | null;
  hasRoom: boolean;
  run: LocalAiRun | null;
};
export type LocalAiRefusal = 'running' | 'elsewhere';

const SIGN_IN_MS = 15 * 60_000;
const TRIAL_MS = 5 * 60_000;
const ASK_AGAIN_MS = 2_000;
const FILE = 'local-ai.json';
/** `starts` says that Ollama did not run by itself, so agentd starts it. `model` is the one that passed its trial. */
const Saved = z.object({ starts: z.boolean().default(false), model: z.string().nullable().default(null) });

type Parts = { ollama: Ollama; program: Pick<OllamaProgram, 'path' | 'install' | 'start' | 'close'>; computer: () => Promise<Computer>; sizeOf: typeof downloadSize; recommended: typeof recommendedModels; trialMs: number };

export class LocalAi {
  readonly #home: string;
  readonly #isHere: boolean;
  readonly #changed: () => void;
  readonly #parts: Parts;
  #saved: z.infer<typeof Saved>;
  #run: LocalAiRun | null = null;
  #seen: Omit<LocalAiView, 'run'> | null = null;
  #controller: AbortController | null = null;
  #done: Promise<void> = Promise.resolve();

  constructor(home: string, baseURL: string, find: (name: string) => string | null, changed: () => void, parts: Partial<Parts> = {}) {
    this.#home = home;
    this.#changed = changed;
    this.#saved = this.#read();
    try {
      loopbackUrl(baseURL);
      this.#isHere = true;
    } catch {
      this.#isHere = false;
    }
    this.#parts = { ollama: new Ollama(baseURL), program: new OllamaProgram(home, find), computer: () => thisComputer(home), sizeOf: downloadSize, recommended: recommendedModels, trialMs: TRIAL_MS, ...parts };
  }

  get model(): string | null {
    return this.#saved.model;
  }

  #read(): z.infer<typeof Saved> {
    try {
      return Saved.parse(JSON.parse(readFileSync(join(this.#home, FILE), 'utf8')));
    } catch {
      return Saved.parse({});
    }
  }

  #save(change: Partial<z.infer<typeof Saved>>): void {
    this.#saved = { ...this.#saved, ...change };
    writeFileSync(join(this.#home, FILE), JSON.stringify(this.#saved), { mode: 0o600 });
  }

  /** After a restart, the Ollama that Skydocked set up has to run again before a Bot can answer. */
  async resume(): Promise<void> {
    const { ollama, program } = this.#parts;
    if (!this.#isHere || !this.#saved.starts || !program.path() || (await ollama.version())) return;
    await program.start(ollama.origin, () => ollama.version(), new AbortController().signal);
    // agentd may have asked for the models before this server could answer.
    this.#changed();
  }

  async view(): Promise<LocalAiView> {
    // A window asks each second while a setup runs, and only the run changes then.
    if (this.#run?.state === 'pending' && this.#seen) return { ...this.#seen, run: this.#run };
    const { ollama, program } = this.#parts;
    const [computer, version, recommendations] = await Promise.all([this.#parts.computer(), ollama.version(), this.#parts.recommended()]);
    const account = version ? await ollama.account().catch((): Account => ({ signedIn: false, url: null })) : null;
    const gpu = bestGpus(computer.gpus);
    const { models: [model = null], isSlow } = localModels(recommendations, computer);
    const isMissing = !version && !program.path();
    const have = version ? await ollama.models(AbortSignal.timeout(ASK_AGAIN_MS)).catch(() => []) : [];
    const ofModel = !model || have.includes(model) ? 0 : await this.#parts.sizeOf(model);
    const ofProgram = isMissing ? programSize(gpu?.maker) : 0;
    const download = ofModel === null || ofProgram === null ? null : ofModel + ofProgram;
    this.#seen = {
      memory: computer.memory, gpu: gpu && { name: gpu.name, memory: gpu.memory },
      server: version ? 'running' : isMissing ? 'missing' : 'stopped',
      plan: account?.signedIn ? account.plan : null,
      model, ready: this.model !== null && have.includes(this.model) ? this.model : null, isSlow, download, hasRoom: hasRoom((ofModel ?? 0) + (ofProgram ?? 0) * UNPACKED, computer),
    };
    return { ...this.#seen, run: this.#run };
  }

  start({ cloud }: z.infer<typeof SetUpLocalAi>): LocalAiRun | LocalAiRefusal {
    if (!this.#isHere) return 'elsewhere';
    if (this.#run?.state === 'pending') return 'running';
    const run: LocalAiRun = { state: 'pending', step: 'start', model: null, received: 0, total: null, signInUrl: null, error: null, result: null, waitSeconds: null };
    const controller = new AbortController();
    this.#run = run;
    this.#controller = controller;
    this.#done = this.#follow(run, cloud, controller.signal).then(
      () => { if (run.state === 'pending') run.state = 'completed'; },
      (error: unknown) => {
        run.state = controller.signal.aborted ? 'cancelled' : 'failed';
        if (!controller.signal.aborted) run.error = errorMessage(error);
      },
    ).finally(() => {
      run.signInUrl = null;
      this.#changed();
    });
    return run;
  }

  async cancel(): Promise<LocalAiRun | null> {
    if (this.#run?.state !== 'pending') return null;
    this.#controller?.abort();
    await this.#done;
    return this.#run;
  }

  async close(): Promise<void> {
    this.#controller?.abort();
    await this.#done;
    await this.#parts.program.close();
  }

  async #follow(run: LocalAiRun, cloud: boolean, signal: AbortSignal): Promise<void> {
    const { ollama, program } = this.#parts;
    const computer = await this.#parts.computer();
    const onProgress = (received: number, total: number | null) => Object.assign(run, { received, total });
    if (!(await ollama.version())) {
      if (!program.path()) {
        const maker = bestGpus(computer.gpus)?.maker;
        const size = programSize(maker);
        if (size && !hasRoom(size * UNPACKED, computer)) throw new Error('There is not enough free disk space for Ollama. Free some space, then try again.');
        run.step = 'install';
        await program.install(maker, signal, onProgress);
      }
      run.step = 'start';
      await program.start(ollama.origin, () => ollama.version(), signal);
      this.#save({ starts: true });
    }
    const recommendations = await this.#parts.recommended();
    if (cloud) {
      run.step = 'sign_in';
      const plan = await this.#signIn(run, signal);
      const model = cloudModel(recommendations, plan);
      if (!model) throw new Error(`Your Ollama plan (${plan}) includes none of the cloud models that Ollama recommends. Choose another AI account, or upgrade at ollama.com.`);
      Object.assign(run, { step: 'download', model, received: 0, total: null });
      await ollama.pull(model, signal, onProgress);
      run.step = 'try';
      if (!(await this.#try(model, signal))?.calledTool) throw new Error(`${model} did not answer a test message as a Bot has to. Try again later.`);
      run.result = model;
      this.#save({ model });
      return;
    }
    const { models } = localModels(recommendations, computer);
    if (models.length === 0) throw new Error('This computer does not have enough memory for a model that can run a Bot. Use an AI account instead.');
    let isShortOfRoom = false;
    let isUnfit = false;
    for (const model of models) {
      const had = (await ollama.models(signal)).includes(model);
      if (!had && !hasRoom((await this.#parts.sizeOf(model)) ?? 0, await this.#parts.computer())) {
        isShortOfRoom = true;
        continue;
      }
      isShortOfRoom = false;
      Object.assign(run, { step: 'download', model, received: 0, total: null });
      if (!had) await ollama.pull(model, signal, onProgress);
      run.step = 'try';
      let isKept = had;
      try {
        const trial = await this.#try(model, signal);
        run.waitSeconds = trial?.promptPerSecond ? secondsToFirstWord(trial) : null;
        isUnfit = trial !== null && isQuickEnough(trial);
        if (trial?.calledTool && isUnfit) {
          run.result = model;
          this.#save({ model });
          isKept = true;
          return;
        }
      } finally {
        // What did not work, or was cancelled, must not fill the disk. A model that the user already had stays.
        if (!isKept) await ollama.remove(model);
      }
    }
    if (isShortOfRoom) throw new Error('There is not enough free disk space for the model. Free some space, then try again.');
    run.state = isUnfit ? 'unfit' : 'too_slow';
  }

  /** Null when the model took too long or gave no answer that counts. */
  async #try(model: string, signal: AbortSignal): Promise<Trial | null> {
    const deadline = AbortSignal.timeout(this.#parts.trialMs);
    try {
      return await this.#parts.ollama.try(model, AbortSignal.any([signal, deadline]));
    } catch (error) {
      signal.throwIfAborted();
      if (deadline.aborted) return null;
      throw error;
    }
  }

  async #signIn(run: LocalAiRun, signal: AbortSignal): Promise<string> {
    const deadline = Date.now() + SIGN_IN_MS;
    while (Date.now() < deadline) {
      const account = await this.#parts.ollama.account(AbortSignal.any([signal, AbortSignal.timeout(10_000)])).catch((error: unknown) => {
        signal.throwIfAborted();
        if (run.signInUrl) return null;
        throw error;
      });
      if (account?.signedIn) return account.plan;
      if (account) run.signInUrl = account.url;
      await sleep(ASK_AGAIN_MS, undefined, { signal });
    }
    throw new Error('Nobody finished the sign-in to Ollama in time. Start again.');
  }
}

import type { Engine } from '../../engine.js';
import type { AgentEvent, EventLog } from '../../events.js';
import { savedFrom, VAULT_FORM_TOOL, VaultForm, VaultFormProblem, type Saved } from './form.js';
import { valuesOf, type AppFormHandler } from './app-forms.js';
import type { Vault } from './vault.js';

type OpenCall = { input: unknown; handler: AppFormHandler };
type FormState = { kind: 'waiting'; app: OpenCall } | { kind: 'waiting'; form: VaultForm; toolNames: string[] } | { kind: 'saved' | 'dismissed' | 'stopped' };
export type SubmitAnswer = { result: 'saved' | 'already_saved' };
export type DismissAnswer = { result: 'dismissed' | 'already_dismissed' };

const decisionIn = (events: AgentEvent[], callId: string) => events.find((event) => event.kind === 'approval_decided' && event.callId === callId);

/** A form was saved when its call was approved. A crash or a failed save can leave an entry whose call never was. */
export function isUnfinished(log: EventLog, { sessionId, callId }: Saved['savedBy']): boolean {
  const events = log.read(sessionId);
  const decided = decisionIn(events, callId);
  return events.some((event) => event.kind === 'tool_call' && event.callId === callId) && !(decided?.kind === 'approval_decided' && decided.decision === 'approve');
}

/** Takes the answer to a form past the chat: the values go to the Vault, and the turn learns only that the call was approved. */
export class VaultForms {
  readonly #engine: Engine;
  readonly #log: EventLog;
  readonly #vault: Vault;
  readonly #appForms: ReadonlyMap<string, AppFormHandler>;
  readonly #saving = new Map<string, Promise<SubmitAnswer>>();
  #lastSave: Promise<unknown> = Promise.resolve();

  constructor(deps: { engine: Engine; log: EventLog; vault: Vault; appForms?: ReadonlyMap<string, AppFormHandler> }) {
    this.#engine = deps.engine;
    this.#log = deps.log;
    this.#vault = deps.vault;
    this.#appForms = deps.appForms ?? new Map();
  }

  async submit(sessionId: string, callId: string, values: Record<string, string>): Promise<SubmitAnswer> {
    const key = `${sessionId}/${callId}`;
    const running = this.#saving.get(key);
    if (running) return running;
    const state = this.#stateOf(sessionId, callId);
    if (state.kind === 'saved') return { result: 'already_saved' };
    if (state.kind !== 'waiting') throw new VaultFormProblem('closed', 'This form is closed, so nothing was saved.');
    const saving = this.#lastSave.then(this.#answer(state, values, { sessionId, callId })).finally(() => this.#saving.delete(key));
    this.#lastSave = saving.catch(() => {});
    this.#saving.set(key, saving);
    return saving;
  }

  async dismiss(sessionId: string, callId: string): Promise<DismissAnswer> {
    await this.#saving.get(`${sessionId}/${callId}`)?.catch(() => {});
    await this.#vault.ready();
    const { kind } = this.#stateOf(sessionId, callId);
    if (kind === 'dismissed') return { result: 'already_dismissed' };
    if (kind !== 'waiting') throw new VaultFormProblem('closed', kind === 'saved' ? 'This form is already saved.' : 'This form is closed.');
    this.#engine.decide(sessionId, callId, 'deny', 'I dismissed the form, so nothing was saved.');
    return { result: 'dismissed' };
  }

  approvalRefusal = (sessionId: string, callId: string): string | null =>
    this.#log.read(sessionId).some((event) => (event.kind === 'tool_call' && event.callId === callId && event.tool === VAULT_FORM_TOOL) || (event.kind === 'waiting_approval' && event.callId === callId && event.form))
      ? 'This call asks for a secret. Fill in its form in the Skydocked desktop app, or deny it.'
      : null;

  /** Checks the values at once, so that a wrong one never waits for the save before it. */
  #answer(state: Extract<FormState, { kind: 'waiting' }>, values: Record<string, string>, call: Saved['savedBy']): () => Promise<SubmitAnswer> {
    if ('form' in state) {
      const saved = savedFrom(state.form, values, call, state.toolNames);
      return () => this.#save(state.form, saved);
    }
    const { input, handler } = state.app;
    const form = handler.form(input);
    if (!form) throw new VaultFormProblem('missing', 'There is no such form.');
    const typed = valuesOf(form, values);
    return async () => {
      await handler.accept(input, typed, call);
      if (this.#engine.decide(call.sessionId, call.callId, 'approve', '') !== 'decided') throw new VaultFormProblem('closed', 'This form is closed.');
      return { result: 'saved' };
    };
  }

  async #save(form: VaultForm, saved: Saved): Promise<SubmitAnswer> {
    const { sessionId, callId } = saved.savedBy;
    await this.#vault.ready();
    const conflict = this.#vault.conflictOf(form);
    if (conflict !== null) {
      this.#engine.decide(sessionId, callId, 'deny', `Nothing was saved, because ${conflict}`);
      throw new VaultFormProblem('closed', `The Vault already uses the name ${form.name}, so nothing was changed.`);
    }
    await this.#vault.put(form, saved, () => this.#engine.decide(sessionId, callId, 'approve', '') === 'decided');
    return { result: 'saved' };
  }

  #stateOf(sessionId: string, callId: string): FormState {
    const events = this.#log.read(sessionId);
    const call = events.find((event) => event.kind === 'tool_call' && event.callId === callId);
    const handler = call?.kind === 'tool_call' ? this.#appForms.get(call.tool) : undefined;
    if (call?.kind !== 'tool_call' || (call.tool !== VAULT_FORM_TOOL && !handler?.form(call.input))) throw new VaultFormProblem('missing', 'There is no such form.');
    const decided = decisionIn(events, callId);
    if (decided?.kind === 'approval_decided') return { kind: decided.decision === 'approve' ? 'saved' : 'dismissed' };
    if (events.some((event) => event.kind === 'tool_result' && event.callId === callId)) return { kind: 'stopped' };
    if (handler) return { kind: 'waiting', app: { input: call.input, handler } };
    const toolNames = events.flatMap((event) => (event.kind === 'segment_started' ? event.tools.map(({ name }) => name) : []));
    return { kind: 'waiting', form: VaultForm.parse(call.input), toolNames };
  }
}

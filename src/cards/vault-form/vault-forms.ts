import type { Engine } from '../../engine.js';
import type { AgentEvent, EventLog } from '../../events.js';
import { savedFrom, VAULT_FORM_TOOL, VaultForm, VaultFormProblem, type Saved } from './form.js';
import type { Vault } from './vault.js';

type FormState = { kind: 'waiting'; form: VaultForm; toolNames: string[] } | { kind: 'saved' | 'dismissed' | 'stopped' };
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
  readonly #saving = new Map<string, Promise<SubmitAnswer>>();
  #lastSave: Promise<unknown> = Promise.resolve();

  constructor(deps: { engine: Engine; log: EventLog; vault: Vault }) {
    this.#engine = deps.engine;
    this.#log = deps.log;
    this.#vault = deps.vault;
  }

  async submit(sessionId: string, callId: string, values: Record<string, string>): Promise<SubmitAnswer> {
    const key = `${sessionId}/${callId}`;
    const running = this.#saving.get(key);
    if (running) return running;
    const state = this.#stateOf(sessionId, callId);
    if (state.kind === 'saved') return { result: 'already_saved' };
    if (state.kind !== 'waiting') throw new VaultFormProblem('closed', 'This form is closed, so nothing was saved.');
    const saved = savedFrom(state.form, values, { sessionId, callId }, state.toolNames);
    const saving = this.#lastSave.then(() => this.#save(state.form, saved)).finally(() => this.#saving.delete(key));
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
    this.#log.read(sessionId).some((event) => event.kind === 'tool_call' && event.callId === callId && event.tool === VAULT_FORM_TOOL)
      ? 'This call asks for a secret. Fill in its form in Orbit, or deny it.'
      : null;

  async #save(form: VaultForm, saved: Saved): Promise<SubmitAnswer> {
    const { sessionId, callId } = saved.savedBy;
    await this.#vault.open();
    const conflict = this.#vault.conflictOf(form);
    if (conflict !== null) {
      this.#engine.decide(sessionId, callId, 'deny', `Nothing was saved, because ${conflict}`);
      throw new VaultFormProblem('closed', `The Vault already uses the name ${form.name}, so nothing was changed.`);
    }
    await this.#vault.put(form.name, saved);
    let isApproved = false;
    try {
      isApproved = this.#engine.decide(sessionId, callId, 'approve', '') === 'decided';
    } finally {
      if (!isApproved) await this.#vault.reload();
    }
    if (isApproved) return { result: 'saved' };
    throw new VaultFormProblem('closed', 'This form was closed while it was being saved, so nothing was saved.');
  }

  #stateOf(sessionId: string, callId: string): FormState {
    const events = this.#log.read(sessionId);
    const call = events.find((event) => event.kind === 'tool_call' && event.callId === callId);
    if (call?.kind !== 'tool_call' || call.tool !== VAULT_FORM_TOOL) throw new VaultFormProblem('missing', 'There is no such form.');
    const decided = decisionIn(events, callId);
    if (decided?.kind === 'approval_decided') return { kind: decided.decision === 'approve' ? 'saved' : 'dismissed' };
    if (events.some((event) => event.kind === 'tool_result' && event.callId === callId)) return { kind: 'stopped' };
    const toolNames = events.flatMap((event) => (event.kind === 'segment_started' ? event.tools.map(({ name }) => name) : []));
    return { kind: 'waiting', form: VaultForm.parse(call.input), toolNames };
  }
}

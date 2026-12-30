import { z } from 'zod';
import { HttpError, type Route } from '../../http.js';
import { VaultFormProblem } from './form.js';
import type { DismissAnswer, SubmitAnswer, VaultForms } from './vault-forms.js';

const Submit = z.strictObject({ values: z.record(z.string(), z.string()) });
const STATUS: Record<VaultFormProblem['kind'], number> = { missing: 404, closed: 409, invalid: 400, unavailable: 503 };

export type Answers = SubmitAnswer | DismissAnswer;
/** The forms of a Bot on a cloud computer. It answers null for every other form. */
type Elsewhere = { answerForm(sessionId: string, callId: string, action: 'submit' | 'dismiss', body: unknown): Promise<Answers | null> };

export function vaultFormRoutes(forms: VaultForms, elsewhere?: Elsewhere): Route[] {
  const answer = async (result: Promise<object>) => {
    try {
      return { status: 200, body: await result };
    } catch (error) {
      throw error instanceof VaultFormProblem ? new HttpError(STATUS[error.kind], error.message) : error;
    }
  };
  return [
    ['POST', '/v1/sessions/:id/vault-forms/:callId', async ({ params: { id = '', callId = '' }, body }) => {
      const given = await body(Submit);
      return answer((async () => (await elsewhere?.answerForm(id, callId, 'submit', given)) ?? forms.submit(id, callId, given.values))());
    }],
    ['POST', '/v1/sessions/:id/vault-forms/:callId/dismiss', ({ params: { id = '', callId = '' } }) => answer((async () => (await elsewhere?.answerForm(id, callId, 'dismiss', {})) ?? forms.dismiss(id, callId))())],
  ];
}

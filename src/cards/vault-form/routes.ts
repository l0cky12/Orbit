import { z } from 'zod';
import { HttpError, type Route } from '../../http.js';
import { VaultFormProblem } from './form.js';
import type { VaultForms } from './vault-forms.js';

const Submit = z.strictObject({ values: z.record(z.string(), z.string()) });
const STATUS: Record<VaultFormProblem['kind'], number> = { missing: 404, closed: 409, invalid: 400, unavailable: 503 };

export function vaultFormRoutes(forms: VaultForms): Route[] {
  const answer = async (result: Promise<object>) => {
    try {
      return { status: 200, body: await result };
    } catch (error) {
      throw error instanceof VaultFormProblem ? new HttpError(STATUS[error.kind], error.message) : error;
    }
  };
  return [
    ['POST', '/v1/sessions/:id/vault-forms/:callId', async ({ params: { id = '', callId = '' }, body }) => answer(forms.submit(id, callId, (await body(Submit)).values))],
    ['POST', '/v1/sessions/:id/vault-forms/:callId/dismiss', ({ params: { id = '', callId = '' } }) => answer(forms.dismiss(id, callId))],
  ];
}

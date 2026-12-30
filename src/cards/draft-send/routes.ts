import { z } from 'zod';
import { HttpError, type Route } from '../../http.js';
import type { DraftCard, DraftCards } from './cards.js';
import { Draft, DraftCardProblem } from './draft.js';
import { FollowUpAction } from './follow-ups.js';

const Revision = z.strictObject({ revision: z.int().nonnegative() });
const SaveBody = Revision.extend({ changes: z.record(z.string(), z.string()) });
const SendBody = Revision.extend({ draft: Draft });

const STATUS: Record<DraftCardProblem['kind'], number> = { missing: 404, invalid: 400, outdated: 409 };

async function answer(work: () => DraftCard | Promise<DraftCard>) {
  try {
    return { status: 200, body: { card: await work() } };
  } catch (error) {
    throw error instanceof DraftCardProblem ? new HttpError(STATUS[error.kind], error.message) : error;
  }
}

export const draftCardRoutes = (cards: DraftCards): Route[] => [
  ['GET', '/v1/draft-cards/:id', ({ params: { id = '' } }) => answer(() => cards.get(id))],
  [
    'POST',
    '/v1/draft-cards/:id/follow-up',
    async ({ params: { id = '' }, body, canStoreText }) => {
      await canStoreText();
      const action = await body(FollowUpAction);
      return answer(async () => {
        await cards.followUps.act(id, action);
        return cards.get(id);
      });
    },
  ],
  [
    'PATCH',
    '/v1/draft-cards/:id',
    async ({ params: { id = '' }, body, canStoreText }) => {
      await canStoreText();
      const { changes, revision } = await body(SaveBody);
      return answer(() => cards.save(id, changes, revision));
    },
  ],
  [
    'POST',
    '/v1/draft-cards/:id/review',
    async ({ params: { id = '' }, body, canStoreText }) => {
      await canStoreText();
      const { draft, revision } = await body(SendBody);
      return answer(() => cards.reviewSlack(id, draft, revision));
    },
  ],
  [
    'POST',
    '/v1/draft-cards/:id/send',
    async ({ params: { id = '' }, body, canStoreText }) => {
      await canStoreText();
      const { draft, revision } = await body(SendBody);
      return answer(() => cards.send(id, draft, revision));
    },
  ],
  [
    'POST',
    '/v1/draft-cards/:id/discard',
    async ({ params: { id = '' }, body }) => {
      const { revision } = await body(Revision);
      return answer(() => cards.discard(id, revision));
    },
  ],
];

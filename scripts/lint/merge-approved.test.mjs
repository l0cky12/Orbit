import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvedHead } from '../merge-approved.mjs';

test('only a green, current, reviewed head is eligible to merge', () => {
  const review = { state: 'APPROVED', commit: { oid: 'abc' }, author: { login: 'reviewer', __typename: 'User' } };
  const reviews = (...nodes) => ({ nodes, pageInfo: { hasNextPage: false } });
  const commits = state => ({ nodes: [{ commit: { oid: 'abc', statusCheckRollup: { state } } }] });
  const pr = { state: 'OPEN', baseRefName: 'main', headRefOid: 'abc', author: { login: 'owner' },
    mergeStateStatus: 'CLEAN', commits: commits('SUCCESS'), latestReviews: reviews(review) };
  assert.deepEqual(approvedHead(pr), ['reviewer']);
  for (const change of [
    { isDraft: true }, { isCrossRepository: true }, { state: 'CLOSED' }, { mergeStateStatus: 'DIRTY' },
    { commits: commits('PENDING') }, { commits: commits('FAILURE') }, { latestReviews: reviews() },
    { latestReviews: reviews(review, { state: 'CHANGES_REQUESTED' }) }, { author: review.author },
    { latestReviews: reviews({ ...review, commit: { oid: 'old' } }) },
    { latestReviews: reviews({ ...review, author: { __typename: 'Bot', login: 'bot' } }) },
  ]) assert.deepEqual(approvedHead({ ...pr, ...change }), []);
});

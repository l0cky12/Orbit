// This runs from main. Never check out a pull request in this job.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function approvedHead(pr) {
  const commit = pr.commits.nodes[0]?.commit;
  if (pr.isDraft || pr.isCrossRepository || pr.baseRefName !== 'main' || pr.state !== 'OPEN'
    || pr.mergeStateStatus !== 'CLEAN' || pr.latestReviews.pageInfo.hasNextPage
    || commit?.oid !== pr.headRefOid || commit?.statusCheckRollup?.state !== 'SUCCESS') return [];
  const reviews = pr.latestReviews.nodes;
  if (reviews.some(review => review.state === 'CHANGES_REQUESTED')) return [];
  return reviews.filter(review => review.state === 'APPROVED' && review.commit?.oid === pr.headRefOid
    && review.author?.__typename === 'User' && review.author.login !== pr.author?.login).map(review => review.author.login);
}

const repo = 'l0cky12/Skydocked';
const api = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8' });
const query = `query {
  repository(owner:"l0cky12", name:"Skydocked") {
    pullRequests(first:100, states:OPEN, baseRefName:"main", orderBy:{field:UPDATED_AT,direction:DESC}) {
      nodes {
        number state isDraft isCrossRepository baseRefName headRefOid mergeStateStatus author { login }
        commits(last:1) { nodes { commit { oid statusCheckRollup { state } } } }
        latestReviews(first:100) {
          pageInfo { hasNextPage }
          nodes { author { __typename login } state commit { oid } }
        }
      }
    }
  }
}`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.env.GITHUB_REF !== 'refs/heads/main' || process.env.GITHUB_REPOSITORY !== repo) throw new Error('Run on main only');
  const result = JSON.parse(api('graphql', '-f', `query=${query}`));
  for (const pr of result.data.repository.pullRequests.nodes) {
    const reviewer = approvedHead(pr).find(login => {
      const { permission } = JSON.parse(api(`repos/${repo}/collaborators/${login}/permission`));
      return ['admin', 'write', 'maintain'].includes(permission);
    });
    if (!reviewer) continue;
    const merged = JSON.parse(api('--method', 'PUT', `repos/${repo}/pulls/${pr.number}/merge`, '-f', 'merge_method=squash', '-f', `sha=${pr.headRefOid}`));
    if (!merged.merged) throw new Error('Merge refused');
    console.log(`Merged #${pr.number} at ${merged.sha}`);
    // A GITHUB_TOKEN merge does not emit a push workflow. Explicit dispatch does.
    for (const workflow of ['ci', 'desktop']) {
      api('--method', 'POST', `repos/${repo}/actions/workflows/${workflow}.yml/dispatches`, '-f', 'ref=main');
    }
    break;
  }
}

#!/usr/bin/env node
/*
 * Deletes the reports that arrived more than 12 months ago, for good. Only the repository owner can delete an issue, so the
 * service cannot do it. Without --delete this only lists them.
 */
import { execFileSync } from 'node:child_process';

const REPOSITORY = 'l0cky12/Skydocked-reports';
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });

const before = new Date();
before.setUTCFullYear(before.getUTCFullYear() - 1);
const day = before.toISOString().slice(0, 10);
const old = JSON.parse(gh('issue', 'list', '--repo', REPOSITORY, '--state', 'all', '--limit', '1000', '--search', `created:<${day}`, '--json', 'number,createdAt'))
  .filter(({ createdAt }) => new Date(createdAt) < before);

const isDelete = process.argv.includes('--delete');
for (const { number, createdAt } of old) {
  if (isDelete) gh('issue', 'delete', String(number), '--repo', REPOSITORY, '--yes');
  console.log(`${isDelete ? 'Deleted' : 'Would delete'} report ${number} of ${createdAt.slice(0, 10)}`);
}
console.log(old.length === 0 ? `No report is older than ${day}.` : isDelete ? 'Done.' : 'Nothing was deleted. Add --delete to delete these reports for good.');

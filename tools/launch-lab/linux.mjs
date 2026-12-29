// Times agentd on Linux, alternating: node tools/launch-lab/linux.mjs <runs> before=<dist> after=<dist>
// "answers" ends when agentd writes its address. "reply" ends when a new chat has its first reply.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [runs, ...sides] = process.argv.slice(2);
const { ApiClient } = await import(pathToFileURL(resolve(sides[0].split('=')[1], 'client.js')));
const apps = sides.map((side) => side.split('='));
for (let run = 0; run < Number(runs); run++) {
  for (const [name, dist] of run % 2 ? apps.toReversed() : apps) {
    const home = mkdtempSync(join(tmpdir(), 'agentd-linux-'));
    writeFileSync(join(home, 'config.json'), '{"port":0,"provider":{"kind":"fake"}}');
    const start = performance.now();
    const child = spawn(process.execPath, [resolve(dist, 'main.js')], { env: { ...process.env, AGENTD_HOME: home }, stdio: 'ignore' });
    const ended = new Promise((done) => { child.once('exit', done); });
    const address = join(home, 'endpoint.json');
    while (!existsSync(address)) { if (child.exitCode !== null) throw new Error(`${name} stopped`); await sleep(5); }
    const answers = Math.round(performance.now() - start);
    const api = ApiClient.local(home);
    const { id } = await api.call('POST', '/v1/sessions', { title: '' });
    await api.call('POST', `/v1/sessions/${id}/messages`, { text: 'Hello' });
    const accepted = Math.round(performance.now() - start);
    for await (const event of api.events(id)) if (event.kind === 'turn_ended') { if (event.status !== 'completed') throw new Error(event.reason); break; }
    console.log(JSON.stringify({ app: name, run, answers, accepted, reply: Math.round(performance.now() - start) }));
    child.kill();
    await ended;
    rmSync(home, { recursive: true, force: true });
  }
}
